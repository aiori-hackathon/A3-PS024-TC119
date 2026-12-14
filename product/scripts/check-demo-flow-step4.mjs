// Focused Step 4 live acceptance: issuer-only restart, replay-Redis loss, offline-locked resumable recovery, 410 GENERATION_RETIRED, and R/S Chrome 1440x900 UI.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { bind, common, docker, node, root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, policyEpochRemainingMs, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import { DEMO_FLOW_BIN_DIR, readContractDigests, verifyDemoFlowBuild } from './build-demo-flow.mjs';
import { STEP4_REPORT_SCHEMA, validateStep4Report } from './verify-demo-flow-step4.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step4.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/demo-flow-step4-${runTag}`;
const uiDir = root + 'product/evidence/demo-flow-step4-ui';
await mkdir(evidenceDir, { recursive: true });
await mkdir(uiDir, { recursive: true });

const commit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
const dirtyLines = (await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim().split(/\r?\n/).filter(Boolean);
const nonDocDirty = dirtyLines.filter(l => !excludedDocs.some(d => l.endsWith(d)));
if (!allowDirty) assert.equal(nonDocDirty.length, 0, 'commit executable/source product changes before running Step 4 acceptance');

const buildManifest = await verifyDemoFlowBuild(root);
const sourceHashes = await computeStep3SourceHashes(root);
const contractDigestsBefore = await readContractDigests(root);
const step5Before = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
const debugBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);

const images = {};
for (const [k, ref] of [
  ['runtime', 'tokenforge-product:finals'],
  ['tls', 'tokenforge-product-tls:finals'],
  ['node', 'node:24.22.1-bookworm-slim'],
  ['redis', 'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'],
]) {
  images[k] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}

const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const report = {
  schema: STEP4_REPORT_SCHEMA,
  at: new Date().toISOString(),
  state: 'INCONCLUSIVE',
  source: {
    commit,
    executable_dirty: nonDocDirty.length > 0,
    excluded_user_runbooks_dirty: dirtyLines.filter(l => excludedDocs.some(d => l.endsWith(d))),
    ...sourceHashes,
    unchanged_at_finish: false,
    step5_release_unchanged: false,
    debug_binaries_unchanged: false,
  },
  build: buildManifest,
  images,
  browser: {
    engine: 'chromium',
    executable_present: true,
    headless: true,
    viewport: '1440x900',
    human_visual_approval: false,
  },
  fixture_checks: {
    offline_lock_refusal_while_role_alive: false,
    interrupted_staging_reuses_exact_candidate: false,
    repeated_g1_g2_g3_unique_candidate_paths: false,
    issuer_fault_and_history_loss_refuse_restart_and_recovery: false,
    horizon_exhaustion_refuses_recovery: false,
    old_voucher_410_vs_wrong_service_unknown_gen_malformed_400: false,
    controller_step4_unit_checks: false,
  },
  live_r_15: null,
  live_s_14: null,
  cleanup: { owned_prefixes: {}, all_removed: false },
  elapsed_ms: 0,
  failure: null,
};

const ownedPrefixes = [];
const cleanups = [];

async function inspectOwnedLeftovers(prefixes) {
  const out = {};
  for (const pfx of prefixes) {
    const uniq = async (...args) => {
      const s = (await docker(...args)).stdout.trim();
      return s ? s.split(/\r?\n/) : [];
    };
    const cs = new Set([...(await uniq('ps', '-a', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Names}}')), ...(await uniq('ps', '-a', '--filter', `name=${pfx}`, '--format', '{{.Names}}'))]);
    const vs = new Set([...(await uniq('volume', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')), ...(await uniq('volume', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}'))]);
    const ns = new Set([...(await uniq('network', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')), ...(await uniq('network', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}'))]);
    out[pfx] = { containers: cs.size, volumes: vs.size, networks: ns.size };
  }
  return out;
}

const clickAction = async (pg, selector, timeout = 60000) => {
  await Promise.all([
    pg.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout }),
    pg.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout }),
    pg.click(selector),
  ]);
  await pg.waitForFunction(() => !document.getElementById('phase')?.textContent?.includes('working') && document.getElementById('last')?.textContent !== 'STARTED', undefined, { timeout });
};

let stage = 'init';
try {
  // ---------------------------------------------------------------------------
  // Phase A: Targeted Step 4 unit + crash/interruption/410 fixtures
  // ---------------------------------------------------------------------------
  stage = 'phase-a-step4-fixtures';
  const unitOut = await exec('node', [root + 'product/scripts/check-demo-flow-step4-unit.mjs'], { cwd: root });
  assert.equal(JSON.parse(unitOut.stdout.trim().split(/\r?\n/).pop()).passed, true);
  report.fixture_checks.controller_step4_unit_checks = true;

  const rtFix = new FiveClientRuntime({ rolling: true, issuerStorage: 'redis', binariesDir: DEMO_FLOW_BIN_DIR, compose: false });
  ownedPrefixes.push(rtFix.prefix);
  cleanups.push(async () => { await rtFix.finish().catch(() => {}); });
  await rtFix.startNetwork();
  for (let i = 0; i < 5; i++) await rtFix.clients[i].call('setup', { ca: rtFix.ca, policy: rtFix.seed.policy, code: rtFix.seed.codes[i] });

  // 1. Offline lock refusal while coordinator/roles are alive
  await assert.rejects(() => rtFix.offline('retire-separated-after-stop'));
  report.fixture_checks.offline_lock_refusal_while_role_alive = true;

  // 2. Horizon exhaustion refusal
  const savedEnd = rtFix.seed.policy.window_end_ms;
  rtFix.seed.policy.window_end_ms = Date.now() + 30000;
  await assert.rejects(() => rtFix.recoverGeneration(), /HORIZON_EXHAUSTED/);
  rtFix.seed.policy.window_end_ms = savedEnd;
  report.fixture_checks.horizon_exhaustion_refuses_recovery = true;

  // 3. Client A gets an unbound voucher on G1 before recovery (for 410 test on G2/G3)
  assert.equal((await rtFix.clients[0].call('get-voucher')).accepted, true);

  // 4. Interrupted staging: after-prepare -> retry -> after-ledger-stage -> retry -> G2 ACTIVATED
  await assert.rejects(() => rtFix.recoverGeneration({ faultInject: 'after-prepare' }), /INJECTED_INTERRUPTION_AFTER_PREPARE/);
  await assert.rejects(() => rtFix.recoverGeneration({ faultInject: 'after-ledger-stage' }), /INJECTED_INTERRUPTION_AFTER_LEDGER_STAGE/);
  const recG2 = await rtFix.recoverGeneration();
  assert.equal(recG2.marker_phase, 'ACTIVATED');
  report.fixture_checks.interrupted_staging_reuses_exact_candidate = true;

  // 5. Repeated G2 -> G3 recovery uses unique candidate path
  const recG3 = await rtFix.recoverGeneration();
  assert.equal(recG3.marker_phase, 'ACTIVATED');
  assert.notEqual(recG3.candidate_dir, recG2.candidate_dir);
  assert.equal(recG3.generation_history.length, 3);
  report.fixture_checks.repeated_g1_g2_g3_unique_candidate_paths = true;

  // 6. Old-voucher 410 GENERATION_RETIRED vs wrong service / unknown generation / malformed -> 400 INVALID_REQUEST
  const retiredCheck = await rtFix.clients[0].call('test-retired');
  assert.equal(retiredCheck.old_voucher?.status, 410);
  assert.equal(retiredCheck.old_voucher?.code, 'GENERATION_RETIRED');
  const negBindProbe = `
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import * as c from '/client/web/src/protocol.ts';
const policy = ${JSON.stringify(rtFix.seed.policy)};
const sha = b => createHash('sha256').update(b).digest('hex');
function uds(sock, host, path, method, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(body);
    const req = http.request({ socketPath: sock, path, method, headers: { host, origin: 'https://app.localhost:8443', connection: 'close', 'content-type': 'application/json', 'content-length': data.length } }, res => {
      const ch = []; res.on('data', d => ch.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(ch) }));
    }); req.on('error', reject); req.end(data);
  });
}
const rMal = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', '{bad');
assert.equal(rMal.status, 400);
const badDesc = { profile: c.spec.profile, version: 1, registration_id: randomBytes(16).toString('hex'), service_id: 'wrong-service', generation_id: policy.generation_id, quota_epoch_id: await c.quotaEpoch(policy, Date.now()), policy_digest: await c.policyDigest(policy), issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 1, voucher_commitment: sha(randomBytes(32)) };
const rWrongSvc = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', JSON.stringify({ profile: c.spec.profile, grant_id: randomBytes(16).toString('hex'), operation_id: randomBytes(16).toString('hex'), descriptor: badDesc, voucher_b64url: c.b64(randomBytes(32)), batch_digest: sha(randomBytes(32)), blinded_requests_b64url: [c.b64(randomBytes(256))] }));
assert.equal(rWrongSvc.status, 400);
const unkDesc = { ...badDesc, service_id: policy.service_id, generation_id: 'f'.repeat(32) };
const rUnkGen = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', JSON.stringify({ profile: c.spec.profile, grant_id: randomBytes(16).toString('hex'), operation_id: randomBytes(16).toString('hex'), descriptor: unkDesc, voucher_b64url: c.b64(randomBytes(32)), batch_digest: sha(randomBytes(32)), blinded_requests_b64url: [c.b64(randomBytes(256))] }));
assert.equal(rUnkGen.status, 400);
console.log(JSON.stringify({ ok: true }));
`;
  await writeFile(evidenceDir + '/neg-bind.mjs', negBindProbe);
  const negOut = await docker('run', '--rm', ...common(), ...rtFix.sub('issuer-public', '/issuer-public', true), ...bind('product/web', '/client/web'), ...bind('product/contracts', '/client/contracts'), ...bind(`product/evidence/demo-flow-step4-${runTag}/neg-bind.mjs`, '/neg.mjs'), node, 'node', '/neg.mjs');
  assert.equal(JSON.parse(negOut.stdout.trim()).ok, true);
  report.fixture_checks.old_voucher_410_vs_wrong_service_unknown_gen_malformed_400 = true;

  // 7. Issuer fault refuses restart & issuer history loss refuses recovery
  const pfxKey = `tf:issuer:v1:${rtFix.seed.policy.service_id}:pending_mutation`;
  await docker('exec', rtFix.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'HSET', pfxKey, 'op_name', 'bind_reserve', 'target_seq', '999', 'owner_boot', 'single', 'generation_id', rtFix.seed.policy.generation_id, 'started_now_ms', String(Date.now()));
  await rtFix.killIssuer();
  const faultRestart = await rtFix.restartIssuer();
  assert.ok(faultRestart.status.issuer_store_faulted || !faultRestart.status.issuer_available);
  await docker('stop', '--time', '2', rtFix.issuerRedis.name).catch(() => {});
  await docker('rm', '-f', rtFix.issuerRedis.name).catch(() => {});
  await assert.rejects(() => rtFix.recoverGeneration());
  report.fixture_checks.issuer_fault_and_history_loss_refuse_restart_and_recovery = true;
  await (cleanups.pop())();

  // ---------------------------------------------------------------------------
  // Phase B & C: Live Primary R (15 roles) & Live Explicit S (14 roles) in Chrome 1440x900
  // ---------------------------------------------------------------------------
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    async function runLiveMode(issuerStorage, roleCount, takeScreenshots) {
      const t0 = performance.now();
      const ctrl = new FiveClientController({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR });
      const srv = await createControlServer({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR, controller: ctrl, port: 0, observeMs: 0 });
      cleanups.push(async () => { await srv.close().catch(() => {}); });

      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', e => pageErrors.push(e.message));
      await page.goto(srv.url, { waitUntil: 'networkidle' });
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/before-step4-idle-1440x900.png', fullPage: true });

      await page.click('#start');
      await page.waitForFunction(() => document.getElementById('phase')?.textContent?.startsWith('RUNNING'), undefined, { timeout: 60000 });
      ownedPrefixes.push(ctrl.run);
      const rem0 = policyEpochRemainingMs(ctrl.runtime.seed.policy).epochRemainingMs;
      if (rem0 < 20000) await sleep(rem0 + 300);

      // Client A: 5 tokens, spend 2 (3 left) for issuer-outage redeem test.
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#get-voucher', 25000);
      await clickAction(page, '#get-tokens', 25000);
      await page.fill('#count', '2');
      await clickAction(page, '#access', 25000);
      assert.equal(ctrl.snapshot().clients[0].available, 3);

      // 1. Issuer outage -> redeem during outage -> acquisition refused -> UI restart -> reattached
      const idBeforeOutage = await ctrl.runtime.runtimeIdentity();
      ctrl.submit({ action: 'kill-issuer' });
      await ctrl.job;
      assert.equal(ctrl.snapshot().phase, 'ISSUER_OUTAGE');

      await page.selectOption('#selected', 'A');
      await page.fill('#count', '1');
      await clickAction(page, '#access', 25000);
      assert.equal(ctrl.snapshot().clients[0].available, 2);

      await page.selectOption('#selected', 'D');
      await clickAction(page, '#get-voucher', 25000);
      assert.notEqual(ctrl.snapshot().last, 'VOUCHER_ACQUIRED');

      await page.click('#recovery-panel summary');
      await clickAction(page, '#restart-issuer', 45000);
      const snapRestart = ctrl.snapshot();
      assert.equal(snapRestart.phase, 'RUNNING');
      assert.equal(snapRestart.recovery_state.phase, 'REATTACHED');
      const idAfterRestart = snapRestart.recovery_state.issuer_restart.identity;
      assert.notEqual(idAfterRestart.issuer_id, idBeforeOutage.issuer_id);
      assert.equal(idAfterRestart.a_id, idBeforeOutage.a_id);
      assert.equal(idAfterRestart.b_id, idBeforeOutage.b_id);
      assert.equal(idAfterRestart.replay_redis_id, idBeforeOutage.replay_redis_id);
      assert.equal(idAfterRestart.issuer_redis_id, idBeforeOutage.issuer_redis_id);
      assert.equal(idAfterRestart.issuer_redis_run_id, idBeforeOutage.issuer_redis_run_id);

      // Wait for a fresh 60s quota epoch so A's exhaustion + C's unbound voucher + lose-replay-redis + recover-generation stay in one epoch.
      const rem = policyEpochRemainingMs(ctrl.runtime.seed.policy).epochRemainingMs;
      if (rem < 56000) await sleep(rem + 300);
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#get-voucher', 25000);
      if (ctrl.snapshot().last === 'VOUCHER_ACQUIRED') {
        await clickAction(page, '#get-tokens', 25000);
      }
      await page.selectOption('#selected', 'C');
      await clickAction(page, '#get-voucher', 25000);

      // 2. Lose replay Redis -> closed authority -> old gen refused -> Recover generation
      await clickAction(page, '#lose-replay-redis', 45000);
      const snapLoss = ctrl.snapshot();
      assert.equal(snapLoss.phase, 'REPLAY_LOST');
      assert.notEqual(snapLoss.recovery_state.replay_loss.after_id, snapLoss.recovery_state.replay_loss.before_id);
      assert.notEqual(snapLoss.recovery_state.replay_loss.after_run_id, snapLoss.recovery_state.replay_loss.before_run_id);
      const lossAccess = await ctrl.runtime.clients[0].call('try-read');
      assert.equal(lossAccess.delivered, false);

      const oldPolicy = structuredClone(ctrl.runtime.seed.policy);
      await clickAction(page, '#recover-generation', 90000);
      const snapRec = ctrl.snapshot();
      assert.equal(snapRec.phase, 'RUNNING');
      assert.equal(snapRec.recovery_state.recovery.marker_phase, 'ACTIVATED');
      const newPolicy = ctrl.runtime.seed.policy;
      assert.equal(newPolicy.service_id, oldPolicy.service_id);
      assert.equal(newPolicy.rolling.quota_anchor_ms, oldPolicy.rolling.quota_anchor_ms);
      assert.equal(newPolicy.rolling.quota_period_ms, oldPolicy.rolling.quota_period_ms);
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/after-step4-recovered-1440x900.png', fullPage: true });

      // 3. Exhausted A stays exhausted; unused D succeeds!
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#get-voucher', 25000);
      assert.equal(ctrl.snapshot().last, 'ALLOWANCE_REFUSED');

      await page.selectOption('#selected', 'D');
      await clickAction(page, '#get-voucher', 25000);
      assert.equal(ctrl.snapshot().last, 'VOUCHER_ACQUIRED');
      await clickAction(page, '#get-tokens', 25000);
      await page.fill('#count', '1');
      await clickAction(page, '#access', 25000);
      assert.equal(ctrl.snapshot().clients[3].delivered, 1);

      // 4. Test retired credentials on A (spent/unspent tokens) & C (old voucher -> 410 GENERATION_RETIRED)
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#test-retired', 25000);
      const retA = ctrl.snapshot().recovery_state.retired_test;
      assert.equal(retA.state, 'PASS');
      assert.deepEqual(retA.deltas, { spends: 0, origin_arrivals: 0, origin_served: 0 });

      await page.selectOption('#selected', 'C');
      await clickAction(page, '#test-retired', 25000);
      const retC = ctrl.snapshot().recovery_state.retired_test;
      assert.equal(retC.state, 'PASS');
      assert.equal(retC.old_voucher?.status, 410);
      assert.equal(retC.old_voucher?.code, 'GENERATION_RETIRED');
      assert.deepEqual(retC.deltas, { spends: 0, origin_arrivals: 0, origin_served: 0 });

      if (takeScreenshots) await page.screenshot({ path: uiDir + '/after-step4-retired-1440x900.png', fullPage: true });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);
      await page.click('#stop');
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });
      const finalSnap = ctrl.snapshot();
      await page.close();
      await (cleanups.pop())();

      return {
        backend: issuerStorage,
        role_count: roleCount,
        ui_page_errors: pageErrors.length,
        ui_horizontal_overflow: overflow,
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
          online_fence_complete: snapLoss.recovery_state.replay_loss.online_fence_complete,
          old_gen_refused_during_loss: true,
          offline_locks_and_retire_completed: true,
          recovery_marker_phase: 'ACTIVATED',
          service_and_schedule_preserved: true,
          exhausted_principal_stays_exhausted: true,
          unused_principal_succeeds: true,
          retired_tokens_refused: true,
          old_voucher_410_generation_retired: true,
          retired_deltas: retC.deltas,
        },
        cleanup: finalSnap.cleanup,
        elapsed_ms: Math.round(performance.now() - t0),
      };
    }

    stage = 'phase-b-live-r';
    report.live_r_15 = await runLiveMode('redis', 15, true);

    stage = 'phase-c-live-s';
    report.live_s_14 = await runLiveMode('sqlite', 14, false);
  } finally {
    await browser.close();
  }

  const sourceAfter = await computeStep3SourceHashes(root);
  const step5After = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
  const debugAfter = await readBinaryHashes(root, 'product/rust/target/debug', false);
  assert.deepEqual(sourceAfter, sourceHashes);
  assert.deepEqual(await readContractDigests(root), contractDigestsBefore);
  assert.deepEqual(step5After, step5Before);
  assert.deepEqual(debugAfter, debugBefore);
  report.source.unchanged_at_finish = true;
  report.source.step5_release_unchanged = true;
  report.source.debug_binaries_unchanged = true;

  const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
  const allRemoved = Object.values(leftovers).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
  report.cleanup = { owned_prefixes: leftovers, all_removed: allRemoved };
  assert.equal(allRemoved, true, 'Docker leftovers detected');
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.state = 'PASS';
  validateStep4Report(report, { requirePass: true });
} catch (error) {
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step4-check-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
  report.cleanup.owned_prefixes = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup.all_removed = Object.values(report.cleanup.owned_prefixes).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step4-demo-flow-receipt.json';
  const pubSha = root + 'product/docs/step4-demo-flow-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;

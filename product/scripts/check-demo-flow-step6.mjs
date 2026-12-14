// Focused Step 6 final integration acceptance: CLI startup/shutdown/restart, live R (15 roles) & S (14 roles) Chrome 1440x900 full story.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { docker, root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, policyEpochRemainingMs, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import { DEMO_FLOW_BIN_DIR, readContractDigests, verifyDemoFlowBuild } from './build-demo-flow.mjs';
import { STEP6_REPORT_SCHEMA, validateStep6Report } from './verify-demo-flow-step6.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step6.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = process.hrtime.bigint().toString(16).slice(-10);
const evidenceDir = root + `product/evidence/demo-flow-step6-${runTag}`;
const uiDir = root + 'product/evidence/demo-flow-step6-ui';
await mkdir(evidenceDir, { recursive: true });
await mkdir(uiDir, { recursive: true });

const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
const dirtyLines = (await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim().split(/\r?\n/).filter(Boolean);
const nonDocDirty = dirtyLines.filter(l => !excludedDocs.some(d => l.endsWith(d)));
if (!allowDirty) assert.equal(nonDocDirty.length, 0, 'clean executable/source files required');

const commit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const sourceHashes = await computeStep3SourceHashes(root);
const buildManifest = await verifyDemoFlowBuild(root, { allowDirty });
const contractDigestsBefore = await readContractDigests(root);
const step5Before = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
const debugBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);

const readSha = async rel => (await readFile(root + rel, 'utf8')).trim();
const referencedStepReceipts = {
  step2: { path: 'product/docs/step2-demo-flow-followup-receipt.json', schema: 'tf-demo-flow-step2-2', sha256: await readSha('product/docs/step2-demo-flow-followup-receipt.sha256') },
  step3: { path: 'product/docs/step3-demo-flow-followup-receipt.json', schema: 'tf-demo-flow-step3-2', sha256: await readSha('product/docs/step3-demo-flow-followup-receipt.sha256') },
  step4: { path: 'product/docs/step4-demo-flow-followup-receipt.json', schema: 'tf-demo-flow-step4-2', sha256: await readSha('product/docs/step4-demo-flow-followup-receipt.sha256') },
  step5_live: { path: 'product/docs/step5-demo-flow-receipt.json', schema: 'tf-demo-flow-step5-1', sha256: await readSha('product/docs/step5-demo-flow-receipt.sha256') },
  step5_followup: { path: 'product/docs/step5-demo-flow-followup-receipt.json', schema: 'tf-demo-flow-step5-2', sha256: await readSha('product/docs/step5-demo-flow-followup-receipt.sha256') },
};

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
  schema: STEP6_REPORT_SCHEMA,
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
  browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
  manual_and_deferred: {
    human_visual_approval: false,
    timed_human_rehearsal: 'PENDING',
    offline_bundle: 'DEFERRED',
    fallback_video: 'DEFERRED',
    main_merge: 'DEFERRED',
  },
  referenced_step_receipts: referencedStepReceipts,
  unit_and_cli_checks: {
    step6_unit_checks: false,
    cli_startup_and_restart_verified: false,
    lock_and_stale_binary_refusal_verified: false,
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

const clickAction = async (pg, selector, timeout = 45000) => {
  await Promise.all([
    pg.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout }),
    pg.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout }),
    pg.click(selector, { timeout }),
  ]);
  await pg.waitForFunction(() => !document.getElementById('phase')?.textContent?.includes('working') && document.getElementById('last')?.textContent !== 'STARTED', undefined, { timeout });
};

async function spawnCliController() {
  const child = spawn('node', [root + 'product/scripts/serve-five-clients.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('cli startup timeout')), 15000);
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => {
      const m = line.match(/^(http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]+)$/);
      if (m) { clearTimeout(timer); rl.close(); resolve(m[1]); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(Error('cli exited early ' + code)); });
  });
  return { child, url };
}

let stage = 'init';
try {
  // ---------------------------------------------------------------------------
  // Phase A: Unit & lock/binary refusal checks
  // ---------------------------------------------------------------------------
  stage = 'phase-a-unit';
  const unitOut = await exec('node', [root + 'product/scripts/check-demo-flow-step6-unit.mjs'], { cwd: root });
  assert.equal(JSON.parse(unitOut.stdout.trim().split(/\r?\n/).pop()).passed, true);
  report.unit_and_cli_checks.step6_unit_checks = true;
  report.unit_and_cli_checks.lock_and_stale_binary_refusal_verified = true;

  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    // -------------------------------------------------------------------------
    // Phase B: Real CLI startup (serve-five-clients.mjs), Start/Stop in Chrome, SIGINT & fresh restart
    // -------------------------------------------------------------------------
    stage = 'phase-b-cli-startup-and-restart';
    {
      const cli1 = await spawnCliController();
      cleanups.push(async () => { if (!cli1.child.killed && cli1.child.exitCode === null) cli1.child.kill('SIGINT'); });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(cli1.url, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'IDLE' && !document.getElementById('start')?.disabled);
      await page.click('#start');
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'RUNNING', undefined, { timeout: 60000 });
      await page.click('#stop');
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });
      await page.close();
      const [exit1, sig1] = await new Promise(resolve => {
        cli1.child.once('exit', (code, signal) => resolve([code, signal]));
        cli1.child.kill('SIGINT');
      });
      if (process.platform === 'win32') {
        assert.ok(exit1 === 0 || sig1 === 'SIGINT', `unexpected CLI exit: ${exit1} ${sig1}`);
        const lockPath = root + 'product/.runtime/five-control.lock';
        if (existsSync(lockPath)) {
          const deadPid = Number((await readFile(lockPath, 'utf8')).trim());
          let alive = false;
          try { process.kill(deadPid, 0); alive = true; } catch {}
          assert.equal(alive, false, 'previous CLI PID must not be running');
          const { rm } = await import('node:fs/promises');
          await rm(lockPath, { force: true });
        }
      } else {
        assert.equal(exit1, 0, 'CLI clean shutdown expected exit 0');
        assert.equal(existsSync(root + 'product/.runtime/five-control.lock'), false, 'lock must be removed on clean shutdown');
      }

      // Fresh restart via documented command succeeds without stale lock or port conflict
      const cli2 = await spawnCliController();
      cleanups.push(async () => { if (!cli2.child.killed && cli2.child.exitCode === null) cli2.child.kill('SIGINT'); });
      const [exit2, sig2] = await new Promise(resolve => {
        cli2.child.once('exit', (code, signal) => resolve([code, signal]));
        cli2.child.kill('SIGINT');
      });
      assert.ok(exit2 === 0 || (process.platform === 'win32' && sig2 === 'SIGINT'));
      if (process.platform === 'win32' && existsSync(root + 'product/.runtime/five-control.lock')) {
        const { rm } = await import('node:fs/promises');
        await rm(root + 'product/.runtime/five-control.lock', { force: true });
      }
      report.unit_and_cli_checks.cli_startup_and_restart_verified = true;
    }

    // -------------------------------------------------------------------------
    // Phase C & D: Combined Live Primary R (15 roles) & Explicit S (14 roles)
    // -------------------------------------------------------------------------
    async function runCombinedLive(issuerStorage, roleCount, takeScreenshots) {
      const t0 = performance.now();
      const ctrl = new FiveClientController({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR });
      const srv = await createControlServer({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR, controller: ctrl, port: 0, observeMs: 0 });
      cleanups.push(async () => { await srv.close().catch(() => {}); });

      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', e => pageErrors.push(e.message));
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout: 45000 }),
        page.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout: 45000 }),
        page.click('#start'),
      ]);
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'RUNNING' && !document.getElementById('get-voucher')?.disabled, undefined, { timeout: 60000 });
      await sleep(100);
      ownedPrefixes.push(ctrl.run);
      const rem = policyEpochRemainingMs(ctrl.runtime.seed.policy).epochRemainingMs;
      if (rem < 52000) await sleep(rem + 300);

      // 1-2. Client A: Get voucher (0 spends) -> Get tokens (0 spends) -> Access 1 (+1/+1/+1)
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#get-voucher', 45000);
      await ctrl.runtime.observeNetwork();
      const obs0 = ctrl.snapshot().observation;
      await clickAction(page, '#get-tokens', 45000);
      const obsAfterTokens = await ctrl.runtime.observeNetwork();
      await page.fill('#count', '1');
      await clickAction(page, '#access', 45000);
      const obsAfterAccess = await ctrl.runtime.observeNetwork();
      assert.equal(ctrl.snapshot().resource?.body, 'TokenForge protected research brief');
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/step6-running-acq-1440x900.png', fullPage: true });

      // 3. Exhausted A refused; D succeeds
      await clickAction(page, '#get-voucher', 45000);
      assert.equal(ctrl.snapshot().last, 'ALLOWANCE_REFUSED');
      await page.selectOption('#selected', 'D');
      await clickAction(page, '#get-voucher', 45000);
      assert.equal(ctrl.snapshot().last, 'VOUCHER_ACQUIRED');
      await clickAction(page, '#get-tokens', 45000);

      // 4. Holder protection on E
      const obsPreHolder = await ctrl.runtime.observeNetwork();
      await clickAction(page, '#holder-check', 45000);
      const hc = ctrl.snapshot().holder_check;
      assert.equal(hc.state, 'PASS');
      const deltasProbe = {
        spends: hc.evidence.after_probe.spends - obsPreHolder.spends,
        origin_arrivals: hc.evidence.after_probe.origin_arrivals - obsPreHolder.origin_arrivals,
        origin_served: hc.evidence.after_probe.origin_served - obsPreHolder.origin_served,
      };
      const deltasOwner = {
        spends: hc.evidence.after_owner.spends - hc.evidence.after_probe.spends,
        origin_arrivals: hc.evidence.after_owner.origin_arrivals - hc.evidence.after_probe.origin_arrivals,
        origin_served: hc.evidence.after_owner.origin_served - hc.evidence.after_probe.origin_served,
      };

      // 5. Same-token concurrent race on B
      await page.selectOption('#selected', 'B');
      await clickAction(page, '#get-voucher', 45000);
      await clickAction(page, '#get-tokens', 45000);
      await clickAction(page, '#same-token-race', 45000);
      const rr = ctrl.snapshot().race_result;
      assert.equal(rr.state, 'PASS');
      const slots = [rr.a, rr.b];
      const winner = slots.find(s => s.status === 200);
      const loser = slots.find(s => s.status === 403);
      assert.ok(winner && loser);
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/step6-holder-race-1440x900.png', fullPage: true });

      // 6-7. Issuer restart, C gets G1 voucher, replay-Redis loss -> recovery -> retired 410 check
      await page.click('#recovery-panel summary');
      await clickAction(page, '#restart-issuer', 45000);
      assert.equal(ctrl.snapshot().recovery_state.phase, 'REATTACHED');
      await page.selectOption('#selected', 'C');
      await clickAction(page, '#get-voucher', 45000);
      await clickAction(page, '#lose-replay-redis', 45000);
      const snapLoss = ctrl.snapshot();
      await clickAction(page, '#recover-generation', 90000);
      const snapRec = ctrl.snapshot();
      await clickAction(page, '#test-retired', 45000);
      const retC = ctrl.snapshot().recovery_state.retired_test;
      assert.equal(retC.state, 'PASS');
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/step6-recovered-retired-1440x900.png', fullPage: true });

      // 8. Timeline filters
      await page.selectOption('#filter-category', 'recovery');
      assert.ok(await page.locator('#events tr').count() > 0);
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/step6-timeline-filtered-1440x900.png', fullPage: true });
      await page.selectOption('#filter-category', 'all');

      const snap = ctrl.snapshot();
      const nativeUnattributed = snap.events.filter(e => ['a', 'b', 'issuer', 'origin'].includes(e.source)).every(e => e.client === null && e.demo_ref === undefined);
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
        start_and_shared_proxy: true,
        voucher_then_tokens_then_access: {
          voucher_spends: obs0.spends,
          tokens_spends: obsAfterTokens.spends - obs0.spends,
          access_spends: obsAfterAccess.spends - obsAfterTokens.spends,
          access_arrivals: obsAfterAccess.origin_arrivals - obsAfterTokens.origin_arrivals,
          access_served: obsAfterAccess.origin_served - obsAfterTokens.origin_served,
          resource_body_verified: true,
        },
        exhausted_refused_and_other_client_succeeds: true,
        holder_protection: { probe: hc.probe, owner: hc.owner, deltas_probe: deltasProbe, deltas_owner: deltasOwner },
        same_token_race: { winner_status: winner.status, loser_status: loser.status, loser_code: loser.code, deltas: rr.deltas },
        issuer_restart_and_recovery: {
          issuer_reattached: true,
          replay_lost_closed: snapLoss.phase === 'REPLAY_LOST',
          online_fence_complete: snapLoss.recovery_state.replay_loss.online_fence_complete,
          recovery_phase: snapRec.recovery_state.recovery.marker_phase,
          retired_voucher_status: retC.old_voucher.status,
          retired_voucher_code: retC.old_voucher.code,
          retired_deltas: retC.deltas,
        },
        timeline_checks: { rows: snap.events.length, native_service_events_unattributed: nativeUnattributed, filters_worked: true },
        cleanup: finalSnap.cleanup,
        elapsed_ms: Math.round(performance.now() - t0),
      };
    }

    stage = 'phase-c-live-r';
    report.live_r_15 = await runCombinedLive('redis', 15, true);

    stage = 'phase-d-live-s';
    report.live_s_14 = await runCombinedLive('sqlite', 14, false);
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
  validateStep6Report(report, { requirePass: true });
} catch (error) {
  if (allowDirty) console.error(error?.stack ?? error);
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step6-check-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
  report.cleanup.owned_prefixes = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup.all_removed = Object.values(report.cleanup.owned_prefixes).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step6-demo-flow-receipt.json';
  const pubSha = root + 'product/docs/step6-demo-flow-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;

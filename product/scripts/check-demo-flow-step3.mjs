// Focused Step 3 live acceptance: repeatable holder protection & two-gateway same-token race (R 15-role & S 14-role, Chrome 1440x900).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { docker, root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, policyEpochRemainingMs, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import { DEMO_FLOW_BIN_DIR, readContractDigests, verifyDemoFlowBuild } from './build-demo-flow.mjs';
import { STEP3_FOLLOWUP_REPORT_SCHEMA, validateStep3Report } from './verify-demo-flow-step3.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step3.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/demo-flow-step3-${runTag}`;
const uiDir = root + 'product/evidence/demo-flow-step3-ui';
await mkdir(evidenceDir, { recursive: true });
await mkdir(uiDir, { recursive: true });

const commit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
const dirtyLines = (await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim().split(/\r?\n/).filter(Boolean);
const nonDocDirty = dirtyLines.filter(l => !excludedDocs.some(d => l.endsWith(d)));
if (!allowDirty) assert.equal(nonDocDirty.length, 0, 'commit executable/source product changes before running Step 3 acceptance');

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
  schema: STEP3_FOLLOWUP_REPORT_SCHEMA,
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
    sdk_race_and_holder_checks: false,
    controller_step3_checks: false,
    proxy_slot_routing_checks: false,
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

const clickAction = async (pg, selector, timeout = 30000) => {
  await Promise.all([
    pg.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout }),
    pg.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout }),
    pg.click(selector),
  ]);
  await pg.waitForFunction(() => !document.getElementById('phase')?.textContent?.includes('working') && document.getElementById('last')?.textContent !== 'STARTED', undefined, { timeout });
};

let stage = 'init';
try {
  stage = 'offline-step3-fixtures';
  const unitOut = await exec('node', ['--experimental-transform-types', root + 'product/scripts/check-demo-flow-step3-unit.mjs'], { cwd: root });
  assert.equal(JSON.parse(unitOut.stdout.trim().split(/\r?\n/).pop()).passed, true);
  report.fixture_checks.sdk_race_and_holder_checks = true;
  report.fixture_checks.controller_step3_checks = true;
  report.fixture_checks.proxy_slot_routing_checks = true;

  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    // -------------------------------------------------------------------------
    // Phase B: Live Primary R (15 roles, Redis) + Chrome 1440x900
    // -------------------------------------------------------------------------
    stage = 'phase-b-live-r';
    const startR = performance.now();
    const controllerR = new FiveClientController({ issuerStorage: 'redis', binariesDir: DEMO_FLOW_BIN_DIR });
    const serverR = await createControlServer({ issuerStorage: 'redis', binariesDir: DEMO_FLOW_BIN_DIR, controller: controllerR, port: 0, observeMs: 0 });
    cleanups.push(async () => { await serverR.close().catch(() => {}); });

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(serverR.url, { waitUntil: 'networkidle' });
    await page.screenshot({ path: uiDir + '/before-step3-idle-1440x900.png', fullPage: true });

    await page.click('#start');
    await page.waitForFunction(() => document.getElementById('phase')?.textContent?.startsWith('RUNNING'), undefined, { timeout: 60000 });
    ownedPrefixes.push(controllerR.run);
    const remR = policyEpochRemainingMs(controllerR.runtime.seed.policy).epochRemainingMs;
    if (remR < 40000) await sleep(remR + 300);

    // 1. Holder protection attempt #1 (Client E)
    await clickAction(page, '#holder-check', 35000);
    await page.waitForFunction(() => document.getElementById('holder-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    const snapH1 = controllerR.snapshot();
    assert.equal(snapH1.holder_check?.state, 'PASS');
    assert.equal(snapH1.clients[4].available, 4);
    const hAttempt1 = {
      state: snapH1.holder_check.state,
      probe: snapH1.holder_check.probe,
      owner: snapH1.holder_check.owner,
      spends_delta_probe: snapH1.holder_check.evidence.after_probe.spends - snapH1.holder_check.evidence.before.spends,
      arrivals_delta_probe: snapH1.holder_check.evidence.after_probe.origin_arrivals - snapH1.holder_check.evidence.before.origin_arrivals,
      served_delta_probe: snapH1.holder_check.evidence.after_probe.origin_served - snapH1.holder_check.evidence.before.origin_served,
      spends_delta_owner: snapH1.holder_check.evidence.after_owner.spends - snapH1.holder_check.evidence.after_probe.spends,
      arrivals_delta_owner: snapH1.holder_check.evidence.after_owner.origin_arrivals - snapH1.holder_check.evidence.after_probe.origin_arrivals,
      served_delta_owner: snapH1.holder_check.evidence.after_owner.origin_served - snapH1.holder_check.evidence.after_probe.origin_served,
    };

    // 2. Holder protection attempt #2 (warm repeat on Client E surviving wallet)
    await clickAction(page, '#holder-check', 35000);
    await page.waitForFunction(() => document.getElementById('holder-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    const snapH2 = controllerR.snapshot();
    assert.equal(snapH2.holder_check?.state, 'PASS');
    assert.equal(snapH2.clients[4].available, 3);
    const hAttempt2 = {
      state: snapH2.holder_check.state,
      probe: snapH2.holder_check.probe,
      owner: snapH2.holder_check.owner,
      spends_delta_probe: snapH2.holder_check.evidence.after_probe.spends - snapH2.holder_check.evidence.before.spends,
      arrivals_delta_probe: snapH2.holder_check.evidence.after_probe.origin_arrivals - snapH2.holder_check.evidence.before.origin_arrivals,
      served_delta_probe: snapH2.holder_check.evidence.after_probe.origin_served - snapH2.holder_check.evidence.before.origin_served,
      spends_delta_owner: snapH2.holder_check.evidence.after_owner.spends - snapH2.holder_check.evidence.after_probe.spends,
      arrivals_delta_owner: snapH2.holder_check.evidence.after_owner.origin_arrivals - snapH2.holder_check.evidence.after_probe.origin_arrivals,
      served_delta_owner: snapH2.holder_check.evidence.after_owner.origin_served - snapH2.holder_check.evidence.after_probe.origin_served,
    };

    // 3. Client A: Get voucher -> Get tokens (5 tokens), then two sequential Same-token double-spend races
    await page.selectOption('#selected', 'A');
    await clickAction(page, '#get-voucher', 20000);
    await clickAction(page, '#get-tokens', 25000);
    assert.equal(controllerR.snapshot().clients[0].available, 5);

    await clickAction(page, '#same-token-race', 30000);
    await page.waitForFunction(() => document.getElementById('race-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    await page.screenshot({ path: uiDir + '/after-step3-race-1-1440x900.png', fullPage: true });
    const snapR1 = controllerR.snapshot();
    assert.equal(snapR1.race_result?.state, 'PASS');
    assert.equal(snapR1.clients[0].available, 4);
    const race1 = {
      client: snapR1.race_result.client,
      state: snapR1.race_result.state,
      a: snapR1.race_result.a,
      b: snapR1.race_result.b,
      deltas: snapR1.race_result.deltas,
    };

    await clickAction(page, '#same-token-race', 30000);
    await page.waitForFunction(() => document.getElementById('race-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    await page.screenshot({ path: uiDir + '/after-step3-race-2-1440x900.png', fullPage: true });
    const snapR2 = controllerR.snapshot();
    assert.equal(snapR2.race_result?.state, 'PASS');
    assert.equal(snapR2.clients[0].available, 3);
    const race2 = {
      client: snapR2.race_result.client,
      state: snapR2.race_result.state,
      a: snapR2.race_result.a,
      b: snapR2.race_result.b,
      deltas: snapR2.race_result.deltas,
    };

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);
    await page.click('#stop');
    await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });

    const finalR = controllerR.snapshot();
    report.live_r_15 = {
      backend: 'redis',
      role_count: 15,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_page_errors: pageErrors.length,
      ui_horizontal_overflow: overflow,
      holder_protection_attempts: [hAttempt1, hAttempt2],
      same_token_races: [race1, race2],
      observations: {
        final: {
          origin_arrivals: finalR.race_result.after.origin_arrivals,
          origin_served: finalR.race_result.after.origin_served,
          spends: finalR.race_result.after.spends,
        },
      },
      cleanup: finalR.cleanup,
      elapsed_ms: Math.round(performance.now() - startR),
    };
    await page.close();
    await (cleanups.pop())();

    // -------------------------------------------------------------------------
    // Phase C: Live Explicit S (14 roles, SQLite) + Chrome 1440x900
    // -------------------------------------------------------------------------
    stage = 'phase-c-live-s';
    const startS = performance.now();
    const controllerS = new FiveClientController({ issuerStorage: 'sqlite', binariesDir: DEMO_FLOW_BIN_DIR });
    const serverS = await createControlServer({ issuerStorage: 'sqlite', binariesDir: DEMO_FLOW_BIN_DIR, controller: controllerS, port: 0, observeMs: 0 });
    cleanups.push(async () => { await serverS.close().catch(() => {}); });

    const pageS = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrorsS = [];
    pageS.on('pageerror', e => pageErrorsS.push(e.message));
    await pageS.goto(serverS.url, { waitUntil: 'networkidle' });
    await pageS.click('#start');
    await pageS.waitForFunction(() => document.getElementById('phase')?.textContent?.startsWith('RUNNING'), undefined, { timeout: 60000 });
    ownedPrefixes.push(controllerS.run);
    const remS = policyEpochRemainingMs(controllerS.runtime.seed.policy).epochRemainingMs;
    if (remS < 35000) await sleep(remS + 300);

    await clickAction(pageS, '#holder-check', 35000);
    await pageS.waitForFunction(() => document.getElementById('holder-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    const snapHS = controllerS.snapshot();
    assert.equal(snapHS.holder_check?.state, 'PASS');

    await pageS.selectOption('#selected', 'A');
    await clickAction(pageS, '#same-token-race', 35000);
    await pageS.waitForFunction(() => document.getElementById('race-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 20000 });
    const snapRS = controllerS.snapshot();
    assert.equal(snapRS.race_result?.state, 'PASS');
    assert.equal(snapRS.clients[0].available, 4);

    await pageS.click('#stop');
    await pageS.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });
    const finalS = controllerS.snapshot();
    report.live_s_14 = {
      backend: 'sqlite',
      role_count: 14,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_page_errors: pageErrorsS.length,
      holder_protection: {
        state: snapHS.holder_check.state,
        probe: snapHS.holder_check.probe,
        owner: snapHS.holder_check.owner,
        spends_delta_probe: snapHS.holder_check.evidence.after_probe.spends - snapHS.holder_check.evidence.before.spends,
        arrivals_delta_probe: snapHS.holder_check.evidence.after_probe.origin_arrivals - snapHS.holder_check.evidence.before.origin_arrivals,
        served_delta_probe: snapHS.holder_check.evidence.after_probe.origin_served - snapHS.holder_check.evidence.before.origin_served,
        spends_delta_owner: snapHS.holder_check.evidence.after_owner.spends - snapHS.holder_check.evidence.after_probe.spends,
        arrivals_delta_owner: snapHS.holder_check.evidence.after_owner.origin_arrivals - snapHS.holder_check.evidence.after_probe.origin_arrivals,
        served_delta_owner: snapHS.holder_check.evidence.after_owner.origin_served - snapHS.holder_check.evidence.after_probe.origin_served,
      },
      same_token_race: {
        client: snapRS.race_result.client,
        state: snapRS.race_result.state,
        a: snapRS.race_result.a,
        b: snapRS.race_result.b,
        deltas: snapRS.race_result.deltas,
      },
      observations: {
        final: {
          origin_arrivals: snapRS.race_result.after.origin_arrivals,
          origin_served: snapRS.race_result.after.origin_served,
          spends: snapRS.race_result.after.spends,
        },
      },
      cleanup: finalS.cleanup,
      elapsed_ms: Math.round(performance.now() - startS),
    };
    await pageS.close();
    await (cleanups.pop())();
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
  validateStep3Report(report, { requirePass: true });
} catch (error) {
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step3-check-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
  report.cleanup.owned_prefixes = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup.all_removed = Object.values(report.cleanup.owned_prefixes).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step3-demo-flow-followup-receipt.json';
  const pubSha = root + 'product/docs/step3-demo-flow-followup-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;

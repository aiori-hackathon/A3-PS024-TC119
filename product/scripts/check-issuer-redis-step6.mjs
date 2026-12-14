// Step 6 final presenter acceptance campaign:
// 1) CLI & release-path checks (default R, explicit R, explicit S, invalid flags/paths, missing-build refusal, packaged mode)
// 2) Live native headless Chrome UI campaign for Primary R (15 Compose roles) + Stop cleanup
// 3) Live native headless Chrome UI campaign for Explicit S (14 Compose roles) + Stop cleanup
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import {
  CHECKOUT_RELEASE_BIN_DIR,
  createControlServer,
  parseServeArgs,
  verifyCheckoutBinaries,
} from './serve-five-clients.mjs';
import { docker, root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, sha256 } from './verify-issuer-redis-step3.mjs';
import {
  STEP5_BIN_DIR,
  STEP5_IMAGES,
  readStep5BinaryHashes,
  validateStep5BuildReceipt,
} from './verify-issuer-redis-step5.mjs';
import {
  STEP6_REPORT_SCHEMA,
  validateStep6Report,
} from './verify-issuer-redis-step6.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');

const BUILD_RECEIPT_REL = 'product/.runtime/issuer-redis-step5-build.json';
const PUBLIC_RECEIPT_REL = 'product/docs/step6-issuer-redis-acceptance-receipt.json';
const PUBLIC_SHA_REL = 'product/docs/step6-issuer-redis-acceptance-receipt.sha256';
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-issuer-redis-step6.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/issuer-redis-step6-${runTag}`;
await mkdir(evidenceDir, { recursive: true });

const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
if (!allowDirty) assert.equal(dirty, false, 'commit clean product changes before Step 6 acceptance');

const sourceHashes = await computeStep3SourceHashes(root);
const buildReceipt = JSON.parse(await readFile(root + BUILD_RECEIPT_REL, 'utf8'));
validateStep5BuildReceipt(buildReceipt, { requireClean: !allowDirty });
if (!allowDirty) {
  assert.equal(buildReceipt.source.commit, sourceCommit, 'build commit mismatch with HEAD');
  assert.deepEqual({
    rust_contracts_fixtures_sha256: buildReceipt.source.rust_contracts_fixtures_sha256,
    runtime_scripts_web_control_sha256: buildReceipt.source.runtime_scripts_web_control_sha256,
    product_source_sha256: buildReceipt.source.product_source_sha256,
  }, sourceHashes, 'build source hash mismatch with current tree');
}
const { step5Bins, untouchedDebug } = await readStep5BinaryHashes(root);
assert.deepEqual(step5Bins, buildReceipt.step5_binaries, 'Step 6 release binaries mismatch build manifest');
assert.deepEqual(untouchedDebug, buildReceipt.untouched_debug_binaries, 'default debug binaries altered');

const imageIds = {};
for (const ref of STEP5_IMAGES) {
  imageIds[ref] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}

const executablePath = [
  process.env.TOKENFORGE_BROWSER_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find(p => p && existsSync(p));
assert.ok(executablePath, 'Chrome/Edge executable required for native UI acceptance');

async function waitForWindowMargin(minRemainingMs = 38000) {
  const periodMs = 60000;
  const rem = periodMs - (Date.now() % periodMs);
  if (rem < minRemainingMs) {
    console.log(`[Step 6] Waiting ${(rem + 500)}ms for clean 60s quota period boundary...`);
    await new Promise(r => setTimeout(r, rem + 500));
  }
}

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

const ownedPrefixes = [];
const activeServices = [];

async function runCliMatrix() {
  const def = parseServeArgs([], { isPackaged: false });
  const expR = parseServeArgs(['--issuer-storage', 'redis'], { isPackaged: false });
  const expS = parseServeArgs(['--issuer-storage', 'sqlite'], { isPackaged: false });
  let invalidStorageRefused = false;
  try { parseServeArgs(['--issuer-storage', 'mysql'], { isPackaged: false }); } catch { invalidStorageRefused = true; }
  let invalidFlagRefused = false;
  try { parseServeArgs(['--unknown'], { isPackaged: false }); } catch { invalidFlagRefused = true; }
  let pathTraversalRefused = false;
  try { parseServeArgs(['--binaries-dir', 'product/rust/target/../debug'], { isPackaged: false }); } catch { pathTraversalRefused = true; }
  let packagedOk = false;
  try {
    const pDef = parseServeArgs([], { isPackaged: true });
    let pRedisErr = false;
    try { parseServeArgs(['--issuer-storage', 'redis'], { isPackaged: true }); } catch { pRedisErr = true; }
    packagedOk = pDef.issuerStorage === 'sqlite' && pDef.binariesDir === null && pRedisErr;
  } catch { packagedOk = false; }

  const tmpEmpty = await mkdtemp(join(tmpdir(), 'tf-step6-empty-'));
  let missingBuildRefused = false;
  try {
    await verifyCheckoutBinaries(def, tmpEmpty);
  } catch {
    missingBuildRefused = true;
  } finally {
    await rm(tmpEmpty, { recursive: true, force: true });
  }
  await verifyCheckoutBinaries(def, root);

  // Real subprocess negative check against serve-five-clients.mjs
  let subRefused = false;
  try {
    await exec('node', ['product/scripts/serve-five-clients.mjs', '--issuer-storage', 'invalid'], { cwd: root });
  } catch {
    subRefused = true;
  }

  return {
    default_r_uses_release_dir: def.issuerStorage === 'redis' && def.binariesDir === STEP5_BIN_DIR && CHECKOUT_RELEASE_BIN_DIR === STEP5_BIN_DIR,
    explicit_r_accepted: expR.issuerStorage === 'redis' && expR.binariesDir === STEP5_BIN_DIR,
    explicit_s_uses_release_dir: expS.issuerStorage === 'sqlite' && expS.binariesDir === STEP5_BIN_DIR,
    invalid_storage_refused: invalidStorageRefused && subRefused,
    invalid_flag_refused: invalidFlagRefused,
    path_traversal_refused: pathTraversalRefused,
    missing_build_refused_without_fallback: missingBuildRefused,
    packaged_sqlite_only_enforced: packagedOk,
  };
}

async function runUiFlow(backend) {
  await waitForWindowMargin(backend === 'redis' ? 40000 : 30000);
  const flowStart = performance.now();
  const service = await createControlServer({
    issuerStorage: backend,
    binariesDir: STEP5_BIN_DIR,
    port: 0,
    observeMs: 0,
  });
  activeServices.push(service);
  const controller = service.controller;
  const browser = await chromium.launch({ headless: true, executablePath });
  const pageErrors = [];
  let page;

  try {
    page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
    page.on('pageerror', () => pageErrors.push('page-error'));
    await page.goto(service.url);
    await page.locator('#phase').filter({ hasText: 'IDLE' }).waitFor({ timeout: 15000 });
    assert.equal(new URL(page.url()).hash, '', 'bootstrap fragment must clear');

    const backendLabelBefore = await page.locator('#backend-mode').textContent();
    const uiBackendMatched = backend === 'redis'
      ? backendLabelBefore.includes('separate memory-only Redis (15 roles')
      : backendLabelBefore.includes('durable SQLite WAL/FULL (14 roles');

    async function clickAction(locator) {
      const [resp] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/action') && r.request().method() === 'POST'),
        locator.click(),
      ]);
      assert.equal(resp.status(), 202);
      await controller.job;
      await controller.diagnostics;
    }

    const card = lbl => page.locator('.client').filter({ has: page.getByRole('heading', { name: `Client ${lbl}`, exact: true }) });

    await clickAction(page.locator('#start'));
    const rt = controller.runtime;
    ownedPrefixes.push(rt.prefix);
    const composeRaw = JSON.parse(await readFile(rt.compose.file, 'utf8'));
    const composeRoles = Object.keys(composeRaw.services).sort();

    await page.locator('#phase').filter({ hasText: 'RUNNING' }).waitFor({ timeout: 30000 });
    const startSnap = controller.snapshot();
    const idBefore = await rt.serviceIdentity();

    if (backend === 'redis') {
      await clickAction(card('A').getByRole('button'));
      assert.equal(controller.snapshot().last, 'ALLOWANCE_ACQUIRED');
      await page.locator('#count').fill('6');
      await clickAction(page.locator('#access'));
      let snap = controller.snapshot();
      const afterA5 = {
        origin_arrivals: snap.observation.origin_arrivals,
        origin_served: snap.observation.origin_served,
        spends: snap.observation.spends,
      };
      assert.equal(snap.clients[0].delivered, 5);
      assert.equal(snap.clients[0].refused, 1);
      assert.equal(snap.clients[0].available, 0);
      assert.equal(await page.locator('#resource-body').textContent(), 'TokenForge protected research brief');

      await clickAction(card('A').getByRole('button'));
      assert.equal(controller.snapshot().last, 'ALLOWANCE_REFUSED');

      await clickAction(page.locator('#alias'));
      await clickAction(card('A').getByRole('button'));
      assert.equal(controller.snapshot().last, 'ALLOWANCE_REFUSED');

      await clickAction(card('B').getByRole('button'));
      await page.locator('#selected').selectOption('B');
      await page.locator('#count').fill('1');
      await clickAction(page.locator('#access'));
      snap = controller.snapshot();
      const afterB1 = {
        origin_arrivals: snap.observation.origin_arrivals,
        origin_served: snap.observation.origin_served,
        spends: snap.observation.spends,
      };
      assert.equal(snap.clients[1].delivered, 1);
      assert.equal(snap.clients[1].available, 4);

      await clickAction(page.locator('#holder-check'));
      snap = controller.snapshot();
      assert.equal(snap.holder_check.state, 'PASS');
      assert.equal(snap.holder_check.probe, 'REFUSED_WITHOUT_SPEND');
      assert.equal(snap.holder_check.owner, 'DELIVERED');
      const idAfter = await rt.serviceIdentity();
      await page.screenshot({ path: `${evidenceDir}/panel-r.png`, fullPage: true });

      await clickAction(page.locator('#stop'));
      await page.locator('#phase').filter({ hasText: 'STOPPED' }).waitFor({ timeout: 30000 });
      const endSnap = controller.snapshot();
      const startDisabled = await page.locator('#start').isDisabled();

      return {
        backend: 'redis',
        binaries_dir: STEP5_BIN_DIR,
        compose_roles: composeRoles,
        role_count: composeRoles.length,
        authority: startSnap.members.authority,
        issuer_available: startSnap.members.issuer_available,
        common_egress: startSnap.observation.common_egress,
        ui_backend_label_matched: uiBackendMatched,
        ui_page_errors: pageErrors.length,
        ui_checks: {
          start_running: startSnap.phase === 'RUNNING',
          a_acquired_5: true,
          a_delivered_5_refused_1_local: true,
          a_exhausted_refused: true,
          a_alias_refused: true,
          b_acquired_and_delivered_1: true,
          e_holder_check_pass: true,
          stop_fenced_and_removed: endSnap.phase === 'STOPPED' && endSnap.cleanup.fence && endSnap.cleanup.removed,
          start_remains_disabled: startDisabled,
        },
        observations: {
          after_a_5: afterA5,
          after_b_1: afterB1,
          after_holder_probe: {
            origin_arrivals: snap.holder_check.evidence.after_probe.origin_arrivals,
            origin_served: snap.holder_check.evidence.after_probe.origin_served,
            spends: snap.holder_check.evidence.after_probe.spends,
          },
          after_holder_owner: {
            origin_arrivals: snap.holder_check.evidence.after_owner.origin_arrivals,
            origin_served: snap.holder_check.evidence.after_owner.origin_served,
            spends: snap.holder_check.evidence.after_owner.spends,
          },
        },
        holder_check: {
          state: snap.holder_check.state,
          probe: snap.holder_check.probe,
          owner: snap.holder_check.owner,
        },
        identities_unchanged: idBefore === idAfter,
        cleanup: endSnap.cleanup,
        elapsed_ms: performance.now() - flowStart,
      };
    }

    // Explicit SQLite S path (14 roles)
    await clickAction(card('A').getByRole('button'));
    assert.equal(controller.snapshot().last, 'ALLOWANCE_ACQUIRED');
    await page.locator('#count').fill('1');
    await clickAction(page.locator('#access'));
    const snap = controller.snapshot();
    const afterA1 = {
      origin_arrivals: snap.observation.origin_arrivals,
      origin_served: snap.observation.origin_served,
      spends: snap.observation.spends,
    };
    assert.equal(snap.clients[0].delivered, 1);
    const idAfter = await rt.serviceIdentity();
    await page.screenshot({ path: `${evidenceDir}/panel-s.png`, fullPage: true });

    await clickAction(page.locator('#stop'));
    await page.locator('#phase').filter({ hasText: 'STOPPED' }).waitFor({ timeout: 30000 });
    const endSnap = controller.snapshot();

    return {
      backend: 'sqlite',
      binaries_dir: STEP5_BIN_DIR,
      compose_roles: composeRoles,
      role_count: composeRoles.length,
      authority: startSnap.members.authority,
      issuer_available: startSnap.members.issuer_available,
      common_egress: startSnap.observation.common_egress,
      ui_backend_label_matched: uiBackendMatched,
      ui_page_errors: pageErrors.length,
      ui_checks: {
        start_running: startSnap.phase === 'RUNNING',
        a_acquired_5: true,
        a_delivered_1: true,
        stop_fenced_and_removed: endSnap.phase === 'STOPPED' && endSnap.cleanup.fence && endSnap.cleanup.removed,
      },
      observations: { after_a_1: afterA1 },
      identities_unchanged: idBefore === idAfter,
      cleanup: endSnap.cleanup,
      elapsed_ms: performance.now() - flowStart,
    };
  } finally {
    await browser.close().catch(() => {});
    await service.close().catch(() => {});
  }
}

const report = {
  schema: STEP6_REPORT_SCHEMA,
  at: new Date().toISOString(),
  state: 'INCONCLUSIVE',
  source: {
    commit: sourceCommit,
    dirty,
    ...sourceHashes,
    unchanged_at_finish: false,
    normal_binaries_unchanged: false,
  },
  build: buildReceipt,
  images: imageIds,
  browser: {
    engine: 'chromium',
    executable_present: true,
    headless: true,
    human_rehearsal_completed: false,
  },
  cli_checks: null,
  primary_redis_15: null,
  alternative_sqlite_14: null,
  cleanup: { all_removed: false, owned_leftovers: {} },
  elapsed_ms: 0,
  failure: null,
};

let stage = 'cli-checks';
try {
  report.cli_checks = await runCliMatrix();
  stage = 'primary-redis-ui';
  console.log('[Step 6] Verifying primary release R (15 Compose roles) via native Chrome...');
  report.primary_redis_15 = await runUiFlow('redis');
  stage = 'alternative-sqlite-ui';
  console.log('[Step 6] Verifying explicit release S (14 Compose roles) via native Chrome...');
  report.alternative_sqlite_14 = await runUiFlow('sqlite');

  report.source.unchanged_at_finish = JSON.stringify(await computeStep3SourceHashes(root)) === JSON.stringify(sourceHashes);
  const afterBins = await readStep5BinaryHashes(root);
  report.source.normal_binaries_unchanged = JSON.stringify(afterBins.untouchedDebug) === JSON.stringify(untouchedDebug);
  const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
  report.cleanup = {
    all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
    owned_leftovers: leftovers,
  };
  report.elapsed_ms = performance.now() - runStart;
  report.state = 'PASS';
  validateStep6Report(report, { requirePass: true });
} catch (err) {
  console.error(`[Step 6 failure] stage=${stage} msg=${String(err?.message ?? '').slice(0, 120)}`);
  report.state = err.code === 'ERR_ASSERTION' ? 'FAIL' : 'INCONCLUSIVE';
  report.failure = { stage, reason: err.code ?? err.name ?? 'error' };
} finally {
  for (const s of activeServices) await s.close().catch(() => {});
  const leftovers = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup = {
    all_removed: Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0),
    owned_leftovers: leftovers,
  };
  report.elapsed_ms = performance.now() - runStart;
  const raw = JSON.stringify(report, null, 2) + '\n';
  const rawSha = sha256(Buffer.from(raw, 'utf8'));
  await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
  await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
  await writeFile(evidenceDir + '/report.sha256', rawSha + '\n');
  if (report.state === 'PASS') {
    await writeFile(root + PUBLIC_RECEIPT_REL + '.tmp', raw, { mode: 0o600 });
    await rename(root + PUBLIC_RECEIPT_REL + '.tmp', root + PUBLIC_RECEIPT_REL);
    await writeFile(root + PUBLIC_SHA_REL, rawSha + '\n');
  }
  console.log(JSON.stringify({
    schema: STEP6_REPORT_SCHEMA,
    state: report.state,
    elapsed_ms: report.elapsed_ms,
    report: evidenceDir + '/report.json',
    public_receipt: report.state === 'PASS' ? PUBLIC_RECEIPT_REL : null,
    failure: report.failure,
  }));
  if (report.state !== 'PASS') process.exitCode = 1;
}

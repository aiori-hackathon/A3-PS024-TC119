// Step 3 isolated acceptance: opt-in 15-container Redis issuer integration vs 14-container SQLite default.
// Enforces clean source freeze, matched isolated build provenance, newly built SQLite execution,
// policy-derived bounded waits, prefix-owned cleanup, and receipt schema verification.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { docker, node, redis, root, rust } from './separated-runtime.mjs';
import {
  STEP3_BIN_DIR,
  STEP3_IMAGES,
  STEP3_REPORT_SCHEMA,
  chunkedSleep,
  computeStep3SourceHashes,
  policyEpochRemainingMs,
  readBinaryHashes,
  sha256,
  validateStep3BuildReceipt,
  validateStep3Report,
} from './verify-issuer-redis-step3.mjs';

const exec = promisify(execFile);
const BUILD_RECEIPT_REL = 'product/.runtime/issuer-redis-step3-build.json';
const PUBLIC_RECEIPT_REL = 'product/docs/step3-issuer-redis-acceptance-receipt.json';
const PUBLIC_SHA_REL = 'product/docs/step3-issuer-redis-acceptance-receipt.sha256';
const CAMPAIGN_DEADLINE_MS = 10 * 60 * 1000;
const allowDirtyFlag = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(a => a === '--allow-dirty'),
  'Usage: node product/scripts/check-issuer-redis-integration.mjs [--allow-dirty]',
);

const checks = [];
const check = (name, ok) => {
  assert.ok(ok, name);
  checks.push(name);
};

const runStart = performance.now();
function assertWithinCampaignBudget() {
  assert.ok(performance.now() - runStart < CAMPAIGN_DEADLINE_MS, 'campaign bounded deadline exceeded');
}

async function waitForPolicyEpochMargin(policy, minEpochMs, label) {
  const { epochRemainingMs, horizonRemainingMs } = policyEpochRemainingMs(policy);
  assert.ok(horizonRemainingMs > minEpochMs + 60000, `${label}: generation horizon remaining (${horizonRemainingMs}ms) insufficient`);
  if (epochRemainingMs < minEpochMs) {
    console.log(
      `${label}: ${epochRemainingMs}ms remaining in current ${policy.rolling.quota_period_ms}ms quota period (< ${minEpochMs}ms); waiting cleanly across boundary in <=15s chunks...`,
    );
    await chunkedSleep(epochRemainingMs + 500, {
      maxChunkMs: 15000,
      maxTotalMs: policy.rolling.quota_period_ms + 2000,
      onChunk: ({ remainingMs, stepMs }) => {
        assertWithinCampaignBudget();
        console.log(`  [${label}] waiting ${stepMs}ms (${remainingMs}ms remaining)`);
      },
    });
  }
  return policyEpochRemainingMs(policy);
}

const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/issuer-redis-step3-${runTag}`;
const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
const sourceHashes = await computeStep3SourceHashes(root);
const buildReceipt = JSON.parse(await readFile(root + BUILD_RECEIPT_REL, 'utf8'));
validateStep3BuildReceipt(buildReceipt, { requireClean: !allowDirtyFlag });
if (!allowDirtyFlag) {
  assert.equal(dirty, false, 'commit clean product changes before accepted Step 3 integration run');
}
assert.equal(buildReceipt.source.commit, sourceCommit, 'build receipt commit mismatch with HEAD');
assert.deepEqual(
  {
    rust_contracts_fixtures_sha256: buildReceipt.source.rust_contracts_fixtures_sha256,
    runtime_scripts_web_control_sha256: buildReceipt.source.runtime_scripts_web_control_sha256,
    product_source_sha256: buildReceipt.source.product_source_sha256,
  },
  sourceHashes,
  'build receipt source hash mismatch with current tree',
);

const step3Binaries = await readBinaryHashes(root, STEP3_BIN_DIR, true);
assert.deepEqual(step3Binaries, buildReceipt.step3_binaries, 'isolated binaries do not match build receipt');
const untouchedDebugBinaries = await readBinaryHashes(root, 'product/rust/target/debug', false);
assert.deepEqual(
  untouchedDebugBinaries,
  buildReceipt.untouched_debug_binaries,
  'default target/debug binaries do not match build receipt',
);

const imageIds = {};
for (const ref of STEP3_IMAGES) {
  imageIds[ref] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}
assert.equal(imageIds['tokenforge-product-toolchain:rust-1.89.0'], buildReceipt.toolchain_image, 'toolchain image ID mismatch');

const report = {
  schema: STEP3_REPORT_SCHEMA,
  at: new Date().toISOString(),
  state: 'INCONCLUSIVE',
  source: {
    commit: sourceCommit,
    dirty,
    ...sourceHashes,
    unchanged_at_finish: false,
    normal_binaries_unchanged: false,
    binaries_dir: STEP3_BIN_DIR,
    binaries: step3Binaries,
    untouched_debug_binaries: untouchedDebugBinaries,
  },
  build: buildReceipt,
  images: imageIds,
  scenarios: {
    sqlite_default_14: null,
    redis_primary_15: null,
    redis_issuer_restart_recovery: null,
    redis_store_loss_isolation: null,
  },
  assertions: checks,
  cleanup: { owned_prefixes: {}, all_removed: false },
  elapsed_ms: 0,
  failure: null,
};

let activeRuntimes = [];
const ownedPrefixes = [];
async function cleanupRuntime(rt) {
  try {
    await rt.finish();
    return { removed: rt.cleanup === true };
  } catch {
    return { removed: false };
  }
}

async function inspectOwnedLeftovers(prefixes) {
  const counts = {};
  for (const pfx of prefixes) {
    const byOwnerC = (await docker('ps', '-a', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Names}}')).stdout.trim();
    const byNameC = (await docker('ps', '-a', '--filter', `name=${pfx}`, '--format', '{{.Names}}')).stdout.trim();
    const cSet = new Set([...(byOwnerC ? byOwnerC.split(/\r?\n/) : []), ...(byNameC ? byNameC.split(/\r?\n/) : [])]);

    const byOwnerV = (await docker('volume', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')).stdout.trim();
    const byNameV = (await docker('volume', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')).stdout.trim();
    const vSet = new Set([...(byOwnerV ? byOwnerV.split(/\r?\n/) : []), ...(byNameV ? byNameV.split(/\r?\n/) : [])]);

    const byOwnerN = (await docker('network', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')).stdout.trim();
    const byNameN = (await docker('network', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')).stdout.trim();
    const nSet = new Set([...(byOwnerN ? byOwnerN.split(/\r?\n/) : []), ...(byNameN ? byNameN.split(/\r?\n/) : [])]);

    counts[pfx] = {
      containers: cSet.size,
      volumes: vSet.size,
      networks: nSet.size,
    };
  }
  return counts;
}

const scenarioCleanupRemoved = {};
try {
  // ---------------------------------------------------------------------------
  // Scenario 1A: Default SQLite mode (14 containers) exercising freshly compiled binaries
  // ---------------------------------------------------------------------------
  {
    const rtSql = new FiveClientRuntime({
      rolling: true,
      issuerStorage: 'sqlite',
      binariesDir: STEP3_BIN_DIR,
      onCheck: check,
    });
    ownedPrefixes.push(rtSql.prefix);
    activeRuntimes.push(rtSql);
    await rtSql.startNetwork();
    await waitForPolicyEpochMargin(rtSql.seed.policy, 20000, 'sqlite-1a');
    const sqlIssuerMount = (await rtSql.inspect(rtSql.issuer.name)).Mounts.find(m => m.Destination === '/binaries');
    const sqlMountSrc = (sqlIssuerMount?.Source ?? '').replaceAll('\\', '/');
    const sqlIsolatedMountOk =
      sqlMountSrc.endsWith('/' + STEP3_BIN_DIR) &&
      sqlIssuerMount?.RW === false &&
      step3Binaries.issuer !== untouchedDebugBinaries.issuer &&
      step3Binaries.admin !== untouchedDebugBinaries.admin;
    check('sqlite default mounts isolated newly built binaries rather than old target/debug', sqlIsolatedMountOk);
    const composeSql = JSON.parse(await readFile(rtSql.compose.file, 'utf8'));
    const sqlRoles = Object.keys(composeSql.services).sort();
    check('sqlite default creates 14 compose services', sqlRoles.length === 14 && !sqlRoles.includes('issuer-redis'));
    for (let i = 0; i < 5; i++) {
      await rtSql.clients[i].call('setup', { ca: rtSql.ca, policy: rtSql.seed.policy, code: rtSql.seed.codes[i] });
    }
    const acq = await rtSql.clients[0].call('acquire');
    check('sqlite default acquire works', acq.accepted === true && acq.count === 5);
    const read = await rtSql.clients[0].call('read');
    check('sqlite default access works', read.delivered === true);
    const obs = await rtSql.observeNetwork();
    check('sqlite independent observation matches', obs.origin_arrivals === 1 && obs.origin_served === 1 && obs.spends === 1);
    const fence = await rtSql.fence();
    check('sqlite default fence completes', fence.fence_complete === true);
    const clean = await cleanupRuntime(rtSql);
    scenarioCleanupRemoved[rtSql.prefix] = clean.removed;
    activeRuntimes = activeRuntimes.filter(x => x !== rtSql);
    check('sqlite default cleanup complete', clean.removed);
    report.scenarios.sqlite_default_14 = {
      prefix: rtSql.prefix,
      binaries_dir: rtSql.binariesDir,
      isolated_binary_mount_verified: sqlIsolatedMountOk,
      compose_services: sqlRoles.length,
      issuer_redis_present: sqlRoles.includes('issuer-redis'),
      acquired_count: acq.count,
      delivered: read.delivered ? 1 : 0,
      origin_arrivals: obs.origin_arrivals,
      origin_served: obs.origin_served,
      spends: obs.spends,
      fence_complete: fence.fence_complete,
      cleanup_removed: clean.removed,
    };
  }

  // ---------------------------------------------------------------------------
  // Scenarios 1B + 2 + 3 + 4 + 5: Opt-in 15-container Redis via FiveClientController
  // ---------------------------------------------------------------------------
  {
    const controller = new FiveClientController({
      issuerStorage: 'redis',
      binariesDir: STEP3_BIN_DIR,
    });
    const submitAndWait = async action => {
      assertWithinCampaignBudget();
      controller.submit(action);
      await controller.job;
      await controller.diagnostics;
      return controller.snapshot();
    };

    let snap = await submitAndWait({ action: 'start' });
    const rt = controller.runtime;
    ownedPrefixes.push(rt.prefix);
    activeRuntimes.push(rt);
    await waitForPolicyEpochMargin(rt.seed.policy, 25000, 'redis-1b');
    check('controller exposes redis storage mode', snap.issuer_storage === 'redis');
    check('controller started cleanly', snap.phase === 'RUNNING' && snap.members?.processes?.['issuer-redis'] === true && snap.members?.issuer_available === true);

    const composeRedis = JSON.parse(await readFile(rt.compose.file, 'utf8'));
    const redisRoles = Object.keys(composeRedis.services).sort();
    const hasIssuerRedis = redisRoles.includes('issuer-redis');
    check('redis opt-in creates 15 compose services', redisRoles.length === 15 && hasIssuerRedis && redisRoles.includes('redis'));

    const irInfo = await rt.inspect(rt.issuerRedis.name);
    const hardenedOk =
      irInfo.Config.Image === redis &&
      irInfo.HostConfig.NetworkMode === 'none' &&
      irInfo.HostConfig.ReadonlyRootfs === true &&
      irInfo.Config.User === '10001:10001' &&
      irInfo.HostConfig.CapDrop?.includes('ALL') &&
      irInfo.HostConfig.SecurityOpt?.includes('no-new-privileges:true') &&
      irInfo.HostConfig.PidsLimit === 128 &&
      irInfo.HostConfig.Memory === 536870912 &&
      Object.keys(irInfo.HostConfig.PortBindings ?? {}).length === 0;
    check('issuer-redis hardened & bounded', hardenedOk);

    const cfgOut = (await docker(
      'exec',
      rt.issuerRedis.name,
      'redis-cli',
      '-s',
      '/issuer-redis/redis.sock',
      '--raw',
      'CONFIG',
      'GET',
      'appendonly',
      'save',
      'maxmemory-policy',
      'maxmemory',
      'port',
      'unixsocketperm',
    )).stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    const cfgMap = {};
    for (let i = 0; i + 1 < cfgOut.length; i += 2) cfgMap[cfgOut[i]] = cfgOut[i + 1];
    const cfgOk =
      cfgMap.appendonly === 'no' &&
      cfgMap.save === '' &&
      cfgMap['maxmemory-policy'] === 'noeviction' &&
      Number(cfgMap.maxmemory) > 0 &&
      Number(cfgMap.maxmemory) < irInfo.HostConfig.Memory &&
      cfgMap.port === '0' &&
      cfgMap.unixsocketperm === '600';
    check('issuer-redis live server config matches noeviction memory-only 0600 unix', cfgOk);

    const hasDest = (info, dest) => info.Mounts.some(m => m.Destination === dest);
    const issuerInfo = await rt.inspect(rt.issuer.name);
    const coordInfo = await rt.inspect(rt.coordinator.name);
    const aInfo = await rt.inspect(rt.a.name);
    const bInfo = await rt.inspect(rt.b.name);
    const appInfo = await rt.inspect(rt.app.name);
    const originInfo = await rt.inspect(rt.origin.name);
    const mountOk =
      hasDest(issuerInfo, '/issuer-redis') &&
      !hasDest(issuerInfo, '/redis') &&
      hasDest(coordInfo, '/issuer-redis') &&
      hasDest(coordInfo, '/issuer-state') &&
      coordInfo.Mounts.find(m => m.Destination === '/issuer-state')?.RW === false &&
      !hasDest(aInfo, '/issuer-redis') &&
      !hasDest(bInfo, '/issuer-redis') &&
      !hasDest(appInfo, '/issuer-redis') &&
      !hasDest(originInfo, '/issuer-redis');
    check('issuer-redis socket and state mount isolation', mountOk);

    // Scenario 2: A acquires 5, accesses 5
    await submitAndWait({ action: 'acquire', client: 'A' });
    snap = await submitAndWait({ action: 'access', client: 'A', count: 5 });
    const deliveredA = snap.clients[0].delivered;
    check('redis A acquired and delivered 5', deliveredA === 5 && snap.observation.origin_arrivals === 5 && snap.observation.spends === 5);

    // Scenario 3: Exhausted A, refill, alias, B independent
    snap = await submitAndWait({ action: 'access', client: 'A', count: 1 });
    const aRefusedCount = snap.clients[0].refused;
    check('redis exhausted A refused', aRefusedCount === 1 && snap.observation.spends === 5);
    snap = await submitAndWait({ action: 'acquire', client: 'A' });
    const aRefillRefused = snap.last === 'ALLOWANCE_REFUSED' && snap.observation.spends === 5;
    check('redis A refill refused', aRefillRefused);
    await submitAndWait({ action: 'alias', client: 'A' });
    snap = await submitAndWait({ action: 'acquire', client: 'A' });
    const aAliasRefused = snap.last === 'ALLOWANCE_REFUSED' && snap.observation.spends === 5;
    check('redis alias refill refused', aAliasRefused);

    await submitAndWait({ action: 'acquire', client: 'B' });
    snap = await submitAndWait({ action: 'access', client: 'B', count: 1 });
    const deliveredB = snap.clients[1].delivered;
    check('redis B independent delivery', deliveredB === 1 && snap.observation.origin_arrivals === 6 && snap.observation.spends === 6);

    // Scenario 4: Holder protection on client E
    snap = await submitAndWait({ action: 'holder-check' });
    const holderState = snap.holder_check?.state;
    const deliveredBeforeRestart = snap.clients.reduce((s, c) => s + c.delivered, 0);
    const originArrivalsBeforeRestart = snap.observation.origin_arrivals;
    const spendsBeforeRestart = snap.observation.spends;
    check(
      'redis holder protection rejects wrong key without spend then delivers to owner',
      holderState === 'PASS' &&
        snap.holder_check?.probe === 'REFUSED_WITHOUT_SPEND' &&
        snap.holder_check?.owner === 'DELIVERED' &&
        originArrivalsBeforeRestart === 7 &&
        spendsBeforeRestart === 7,
    );

    const snapJson = JSON.stringify(snap);
    for (const secret of [...rt.seed.codes, rt.seed.alias]) {
      check('controller snapshot omits sensitive codes', !snapJson.includes(secret));
    }

    // Scenario 5: Actual issuer process stop/restart under continuous store.
    // Wait against fixture's policy epoch clock if < 18s remain so clean outage + restart fits within one epoch
    // (C was never admitted prior to this epoch).
    const preOutageBounds = await waitForPolicyEpochMargin(rt.seed.policy, 18000, 'redis-scenario5-outage');
    await rt.stop(rt.issuer);
    await sleep(2200);
    const snapOutage = await submitAndWait({ action: 'observe' });
    const issuerAvailOutage = snapOutage.members?.issuer_available;
    const authOutage = snapOutage.members?.authority;
    const aRunOutage = snapOutage.members?.processes?.a;
    const bRunOutage = snapOutage.members?.processes?.b;
    check(
      'issuer stop sets issuer_available=false while A/B stay active',
      authOutage === 'ACTIVE' && issuerAvailOutage === false && aRunOutage === true && bRunOutage === true,
    );

    const snapDuringDownC = await submitAndWait({ action: 'acquire', client: 'C' });
    const cAvailOutage = snapDuringDownC.clients[2].available;
    check('acquire refused while issuer process stopped', cAvailOutage === 0 || snapDuringDownC.clients[2].state !== 'usable');

    const snapRedeemOutage = await submitAndWait({ action: 'access', client: 'E', count: 1 });
    const eDeliveredOutage = snapRedeemOutage.clients[4].delivered;
    const spendsAfterOutage = snapRedeemOutage.observation.spends;
    const outageRedeemedE = eDeliveredOutage === 2 && spendsAfterOutage === 8;
    check('existing issued tokens redeem while issuer stopped', outageRedeemedE);

    await rt.removeSockets(
      [...rt.sub('issuer-public', '/issuer-public'), ...rt.sub('admission', '/admission'), ...rt.sub('issuer-control', '/issuer-control')],
      'rm -- /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock',
    );
    rt.issuer = await rt.start(
      'issuer-retry',
      rust,
      rt.issuerMounts(),
      ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rt.storageArgs()],
      'issuer-managed-started',
    );
    await sleep(900);

    const snapReattached = await submitAndWait({ action: 'observe' });
    const reattached = snapReattached.members?.issuer_available === true && snapReattached.members?.authority === 'ACTIVE';
    check('restarted issuer reattached to original coordinator cleanly', reattached);

    const snapResumedC = await submitAndWait({ action: 'acquire', client: 'C' });
    const resumedCAvailable = snapResumedC.clients[2].available;
    check(
      `resumed acquisition on C succeeds (got state=${snapResumedC.clients[2]?.state}, avail=${resumedCAvailable}, last=${snapResumedC.last})`,
      resumedCAvailable === 5,
    );

    let routeA = 0;
    let routeB = 0;
    for (const c of rt.clients) {
      const st = await c.call('path-stats');
      routeA += st.gateway_deliveries.a;
      routeB += st.gateway_deliveries.b;
    }
    check('both gateways active and handling traffic in redis mode', routeA > 0 && routeB > 0);

    const snapStop = await submitAndWait({ action: 'stop' });
    const fenceCompleteRed = snapStop.cleanup.fence;
    const cleanRemovedRed = snapStop.cleanup.removed;
    scenarioCleanupRemoved[rt.prefix] = cleanRemovedRed;
    activeRuntimes = activeRuntimes.filter(x => x !== rt);
    check('redis primary stop fenced and cleaned up', snapStop.phase === 'STOPPED' && fenceCompleteRed === true && cleanRemovedRed === true);

    report.scenarios.redis_primary_15 = {
      prefix: rt.prefix,
      binaries_dir: rt.binariesDir,
      compose_services: redisRoles.length,
      issuer_redis_present: hasIssuerRedis,
      issuer_redis_hardened: hardenedOk,
      issuer_redis_config_valid: cfgOk,
      mount_isolation_valid: mountOk,
      delivered_a: deliveredA,
      a_refused_after_exhaustion: aRefusedCount,
      a_refill_refused: aRefillRefused,
      a_alias_refused: aAliasRefused,
      delivered_b: deliveredB,
      holder_check_state: holderState,
      delivered_before_restart: deliveredBeforeRestart,
      origin_arrivals_before_restart: originArrivalsBeforeRestart,
      spends_before_restart: spendsBeforeRestart,
      route_a: routeA,
      route_b: routeB,
      fence_complete: fenceCompleteRed,
      cleanup_removed: cleanRemovedRed,
    };
    report.scenarios.redis_issuer_restart_recovery = {
      epoch_remaining_before_outage_ms: preOutageBounds.epochRemainingMs,
      issuer_available_during_outage: issuerAvailOutage,
      authority_during_outage: authOutage,
      a_running_during_outage: aRunOutage,
      b_running_during_outage: bRunOutage,
      c_available_during_outage: cAvailOutage,
      outage_redeemed_e: outageRedeemedE,
      e_delivered_after_outage: eDeliveredOutage,
      spends_after_outage: spendsAfterOutage,
      reattached,
      issuer_available_after_restart: snapReattached.members?.issuer_available === true,
      resumed_c_available: resumedCAvailable,
    };
  }

  // ---------------------------------------------------------------------------
  // Scenario 6: Issuer Redis loss/replacement permanently closes issuer_available
  // ---------------------------------------------------------------------------
  {
    const rt = new FiveClientRuntime({
      rolling: true,
      issuerStorage: 'redis',
      binariesDir: STEP3_BIN_DIR,
      onCheck: check,
    });
    ownedPrefixes.push(rt.prefix);
    activeRuntimes.push(rt);
    await rt.startNetwork();
    await waitForPolicyEpochMargin(rt.seed.policy, 20000, 'redis-loss');
    for (let i = 0; i < 2; i++) {
      await rt.clients[i].call('setup', { ca: rt.ca, policy: rt.seed.policy, code: rt.seed.codes[i] });
    }
    const a = rt.clients[0];
    const b = rt.clients[1];
    const acqA = await a.call('acquire');
    check('loss test: A acquired 5', acqA.accepted === true && acqA.count === 5);
    const readA1 = await a.call('read');
    check('loss test: A read 1 before redis loss', readA1.delivered === true);

    await rt.stop(rt.issuerRedis);
    await rt.removeSockets([...rt.sub('issuer-redis', '/issuer-redis')], 'rm -f /issuer-redis/redis.sock');
    rt.issuerRedis = await rt.start(
      'issuer-redis-restarted',
      redis,
      [...rt.sub('issuer-redis', '/issuer-redis'), '--tmpfs', '/data:rw,size=1m,uid=10001,gid=10001'],
      [
        'redis-server', '--port', '0', '--unixsocket', '/issuer-redis/redis.sock', '--unixsocketperm', '600',
        '--save', '', '--appendonly', 'no', '--maxmemory', '33554432', '--maxmemory-policy', 'noeviction', '--databases', '1', '--protected-mode', 'yes', '--loglevel', 'notice',
      ],
      'Ready to accept connections',
    );

    await sleep(900);
    const statusAfterSwap = await rt.control({ action: 'status' });
    check(
      'redis replacement permanently closes issuer_available without closing cluster authority',
      statusAfterSwap.state === 'ACTIVE' && statusAfterSwap.issuer_available === false,
    );

    const acqB = await b.call('acquire');
    check('B acquire refused against replaced issuer-redis', acqB.accepted !== true);

    await sleep(2000);
    const readA2 = await a.call('read');
    const readA3 = await a.call('read');
    const continuedCount = (readA2.delivered ? 1 : 0) + (readA3.delivered ? 1 : 0);
    check('already-issued valid tokens continue through A/B after issuer-redis loss', readA2.delivered === true && readA3.delivered === true);
    const statusStillClosed = await rt.control({ action: 'status' });
    check('issuer_available remains permanently latched false', statusStillClosed.state === 'ACTIVE' && statusStillClosed.issuer_available === false);

    const fence = await rt.fence();
    check(
      'fence refuses to fabricate issuer retirement on lost store',
      fence.fence_complete === false && fence.a_drained === true && fence.b_drained === true && fence.issuer_retired === false,
    );

    await rt.stop(rt.coordinator);
    await rt.stop(rt.issuer);
    await rt.stop(rt.a);
    await rt.stop(rt.b);
    await rt.stop(rt.origin);

    let healthyRetireExitCode = null;
    try {
      await rt.offline('retire-separated-after-stop');
    } catch (e) {
      healthyRetireExitCode = typeof e.code === 'number' ? e.code : -1;
    }
    check('healthy offline_retire refuses replaced redis', healthyRetireExitCode === 78);

    const faultRetire = await rt.offline('retire-faulted-separated-after-stop');
    const faultRetireOut = faultRetire.stdout.trim();
    check(
      'faulted offline retire distinguishes history-lost anchor seal',
      faultRetireOut.includes('separated-faulted-history-lost') && !faultRetireOut.includes('redis-records-retired'),
    );

    const clean = await cleanupRuntime(rt);
    scenarioCleanupRemoved[rt.prefix] = clean.removed;
    activeRuntimes = activeRuntimes.filter(x => x !== rt);
    check('loss test cleanup complete', clean.removed);
    report.scenarios.redis_store_loss_isolation = {
      prefix: rt.prefix,
      binaries_dir: rt.binariesDir,
      a_acquired: acqA.count,
      a_delivered_before_loss: readA1.delivered ? 1 : 0,
      issuer_available_after_swap: statusAfterSwap.issuer_available,
      authority_after_swap: statusAfterSwap.state,
      b_refused: acqB.accepted !== true,
      a_continued_tokens_delivered: continuedCount,
      issuer_available_after_reads: statusStillClosed.issuer_available,
      fence_complete: fence.fence_complete,
      a_drained: fence.a_drained,
      b_drained: fence.b_drained,
      issuer_retired: fence.issuer_retired,
      healthy_offline_retire_exit_code: healthyRetireExitCode,
      offline_retire_faulted_output: faultRetireOut,
      cleanup_removed: clean.removed,
    };
  }

  // Verify source & normal debug binaries remained unchanged throughout run
  const sourceAfter = await computeStep3SourceHashes(root);
  const untouchedAfter = await readBinaryHashes(root, 'product/rust/target/debug', false);
  const dirtyAfter = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
  report.source.unchanged_at_finish =
    JSON.stringify(sourceAfter) === JSON.stringify(sourceHashes) && dirtyAfter === dirty;
  report.source.normal_binaries_unchanged =
    JSON.stringify(untouchedAfter) === JSON.stringify(untouchedDebugBinaries);
  assert.equal(report.source.unchanged_at_finish, true, 'source changed during acceptance run');
  assert.equal(report.source.normal_binaries_unchanged, true, 'default target/debug binaries changed during acceptance run');

  // Inspect ONLY prefixes created by this campaign (never touch unrelated user containers)
  const ownedLeftovers = await inspectOwnedLeftovers(ownedPrefixes);
  const allLeftoversZero = ownedPrefixes.length === 3 &&
    ownedPrefixes.every(pfx => {
      const c = ownedLeftovers[pfx];
      return scenarioCleanupRemoved[pfx] === true && c.containers === 0 && c.volumes === 0 && c.networks === 0;
    });
  check('zero leftover step3 owned containers/volumes/networks', allLeftoversZero);
  report.cleanup = {
    owned_prefixes: ownedLeftovers,
    all_removed: allLeftoversZero,
  };
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.state = 'PASS';
  validateStep3Report(report, { requirePass: true });
} catch (error) {
  report.failure = String(error?.message ?? 'integration-failure').slice(0, 240);
  report.state = error?.code === 'ERR_ASSERTION' ? 'FAIL' : 'INCONCLUSIVE';
  process.exitCode = 1;
} finally {
  for (const rt of [...activeRuntimes]) {
    const clean = await cleanupRuntime(rt);
    scenarioCleanupRemoved[rt.prefix] = clean.removed;
  }
  try {
    const ownedLeftovers = await inspectOwnedLeftovers(ownedPrefixes);
    const allZero = ownedPrefixes.length === 3 &&
      ownedPrefixes.every(pfx => {
        const c = ownedLeftovers[pfx];
        return scenarioCleanupRemoved[pfx] === true && c.containers === 0 && c.volumes === 0 && c.networks === 0;
      });
    report.cleanup = {
      owned_prefixes: ownedLeftovers,
      all_removed: allZero,
    };
  } catch {
    // Preserve actual partial cleanup state without inventing all_removed=true.
    report.cleanup.all_removed = false;
  }
  report.elapsed_ms = Math.round(performance.now() - runStart);
  if (report.state === 'PASS') {
    try {
      validateStep3Report(report, { requirePass: true });
    } catch (verr) {
      report.state = 'FAIL';
      report.failure = String(verr?.message ?? 'receipt-validation-failed').slice(0, 240);
      process.exitCode = 1;
    }
  }
}

await mkdir(evidenceDir, { recursive: true });
const raw = JSON.stringify(report, null, 2) + '\n';
const digest = sha256(Buffer.from(raw, 'utf8'));
await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
await writeFile(evidenceDir + '/report.sha256.tmp', digest + '\n', { mode: 0o600 });
await rename(evidenceDir + '/report.sha256.tmp', evidenceDir + '/report.sha256');

let publicCopied = false;
if (report.state === 'PASS' && !report.source.dirty && process.env.TF_WRITE_PUBLIC_STEP3_RECEIPT === '1') {
  validateStep3Report(JSON.parse(raw), { requirePass: true });
  await writeFile(root + PUBLIC_RECEIPT_REL + '.tmp', raw, { mode: 0o600 });
  await rename(root + PUBLIC_RECEIPT_REL + '.tmp', root + PUBLIC_RECEIPT_REL);
  await writeFile(root + PUBLIC_SHA_REL + '.tmp', digest + '\n', { mode: 0o600 });
  await rename(root + PUBLIC_SHA_REL + '.tmp', root + PUBLIC_SHA_REL);
  publicCopied = true;
}

console.log(JSON.stringify({
  suite: 'issuer-redis-step3-integration',
  schema: report.schema,
  state: report.state,
  assertions: report.assertions.length,
  report: evidenceDir + '/report.json',
  public_receipt: publicCopied ? root + PUBLIC_RECEIPT_REL : null,
  failure: report.failure,
}));

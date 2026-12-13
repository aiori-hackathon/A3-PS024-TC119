// Step 3 isolated acceptance: opt-in 15-container Redis issuer integration vs 14-container SQLite default.
// Binds to freshly built binaries under product/rust/target/step3-redis/debug; never relabels old binaries.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { common, docker, redis, root, rust } from './separated-runtime.mjs';

const exec = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const REDIS_BIN_DIR = 'product/rust/target/step3-redis/debug';

async function fileSha(relPath) {
  return sha(await readFile(root + relPath));
}

async function waitForWindowMargin(minMs = 240000) {
  const period = 60000;
  const horizonLeft = 3600000 - (Date.now() % 3600000);
  if (horizonLeft < minMs) {
    console.log('Waiting for next rolling window horizon...');
    await sleep(horizonLeft + 1000);
  }
  const epochLeft = period - (Date.now() % period);
  if (epochLeft < 20000) {
    await sleep(epochLeft + 500);
  }
}

const checks = [];
const check = (name, ok) => {
  assert.ok(ok, name);
  checks.push(name);
};

const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/issuer-redis-step3-${runTag}`;
const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();

const step3Binaries = {};
for (const [k, rel] of Object.entries({
  admin: `${REDIS_BIN_DIR}/tokenforge-admin`,
  issuer: `${REDIS_BIN_DIR}/tokenforge-issuer`,
  gateway: `${REDIS_BIN_DIR}/tokenforge-gateway`,
  'example-app': `${REDIS_BIN_DIR}/tokenforge-example-app`,
  fixture: `${REDIS_BIN_DIR}/examples/separated-fixture`,
})) {
  step3Binaries[k] = await fileSha(rel);
}

const untouchedDebugBinaries = {};
for (const k of ['admin', 'issuer', 'gateway', 'example-app']) {
  untouchedDebugBinaries[k] = await fileSha(`product/rust/target/debug/tokenforge-${k}`);
}

const report = {
  schema: 'tf-issuer-redis-step3-1',
  at: new Date().toISOString(),
  state: 'RUNNING',
  source: {
    commit: sourceCommit,
    dirty,
    binaries_dir: REDIS_BIN_DIR,
    binaries: step3Binaries,
    untouched_debug_binaries: untouchedDebugBinaries,
  },
  scenarios: {
    sqlite_default_14: null,
    redis_primary_15: null,
    redis_issuer_restart_recovery: null,
    redis_store_loss_isolation: null,
  },
  assertions: checks,
  cleanup: { all_removed: false },
  failure: null,
};

let activeRuntimes = [];
async function cleanupRuntime(rt) {
  try {
    await rt.finish();
    return { removed: rt.cleanup === true };
  } catch {
    return { removed: false };
  }
}

try {
  await waitForWindowMargin();

  // ---------------------------------------------------------------------------
  // Scenario 1A: Default SQLite mode preserves 14 Compose services and delivery
  // ---------------------------------------------------------------------------
  {
    const rtSql = new FiveClientRuntime({
      rolling: true,
      issuerStorage: 'sqlite',
      onCheck: check,
    });
    activeRuntimes.push(rtSql);
    await rtSql.startNetwork();
    const composeSql = JSON.parse(await readFile(rtSql.compose.file, 'utf8'));
    const sqlRoles = Object.keys(composeSql.services).sort();
    check('sqlite default creates 14 compose services', sqlRoles.length === 14 && !sqlRoles.includes('issuer-redis'));
    for (let i = 0; i < 5; i++) {
      await rtSql.clients[i].call('setup', { ca: rtSql.ca, policy: rtSql.seed.policy, code: rtSql.seed.codes[i] });
    }
    const acq = await rtSql.clients[0].call('acquire');
    check('sqlite default acquire works', acq.accepted && acq.count === 5);
    const read = await rtSql.clients[0].call('read');
    check('sqlite default access works', read.delivered);
    const obs = await rtSql.observeNetwork();
    check('sqlite independent observation matches', obs.origin_arrivals === 1 && obs.origin_served === 1 && obs.spends === 1);
    const fence = await rtSql.fence();
    check('sqlite default fence completes', fence.fence_complete === true);
    const clean = await cleanupRuntime(rtSql);
    activeRuntimes = activeRuntimes.filter(x => x !== rtSql);
    check('sqlite default cleanup complete', clean.removed);
    report.scenarios.sqlite_default_14 = {
      compose_services: sqlRoles.length,
      delivered: 1,
      fence_complete: true,
      cleanup_removed: clean.removed,
    };
  }

  // ---------------------------------------------------------------------------
  // Scenarios 1B + 2 + 3 + 4 + 5: Opt-in 15-container Redis via FiveClientController
  // ---------------------------------------------------------------------------
  {
    const controller = new FiveClientController({
      issuerStorage: 'redis',
      binariesDir: REDIS_BIN_DIR,
    });
    const submitAndWait = async action => {
      controller.submit(action);
      await controller.job;
      await controller.diagnostics;
      return controller.snapshot();
    };

    let snap = await submitAndWait({ action: 'start' });
    const rt = controller.runtime;
    activeRuntimes.push(rt);
    check('controller exposes redis storage mode', snap.issuer_storage === 'redis');
    check('controller started cleanly', snap.phase === 'RUNNING' && snap.members?.processes?.['issuer-redis'] === true && snap.members?.issuer_available === true);

    // 1B: Inspect 15 Compose services, container hardening, socket/mount separation, and live Redis config
    const composeRedis = JSON.parse(await readFile(rt.compose.file, 'utf8'));
    const redisRoles = Object.keys(composeRedis.services).sort();
    check('redis opt-in creates 15 compose services', redisRoles.length === 15 && redisRoles.includes('issuer-redis') && redisRoles.includes('redis'));

    const irInfo = await rt.inspect(rt.issuerRedis.name);
    check(
      'issuer-redis hardened & bounded',
      irInfo.Config.Image === redis &&
        irInfo.HostConfig.NetworkMode === 'none' &&
        irInfo.HostConfig.ReadonlyRootfs === true &&
        irInfo.Config.User === '10001:10001' &&
        irInfo.HostConfig.CapDrop?.includes('ALL') &&
        irInfo.HostConfig.SecurityOpt?.includes('no-new-privileges:true') &&
        irInfo.HostConfig.PidsLimit === 128 &&
        irInfo.HostConfig.Memory === 536870912 &&
        Object.keys(irInfo.HostConfig.PortBindings ?? {}).length === 0
    );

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
      'unixsocketperm'
    )).stdout.trim().split(/\r?\n/);
    const cfgMap = {};
    for (let i = 0; i + 1 < cfgOut.length; i += 2) cfgMap[cfgOut[i]] = cfgOut[i + 1];
    check(
      'issuer-redis live server config matches noeviction memory-only 0600 unix',
      cfgMap.appendonly === 'no' &&
        cfgMap.save === '' &&
        cfgMap['maxmemory-policy'] === 'noeviction' &&
        Number(cfgMap.maxmemory) > 0 &&
        Number(cfgMap.maxmemory) < irInfo.HostConfig.Memory &&
        cfgMap.port === '0' &&
        cfgMap.unixsocketperm === '600'
    );

    // Mount isolation check
    const hasDest = (info, dest) => info.Mounts.some(m => m.Destination === dest);
    const issuerInfo = await rt.inspect(rt.issuer.name);
    const coordInfo = await rt.inspect(rt.coordinator.name);
    const aInfo = await rt.inspect(rt.a.name);
    const bInfo = await rt.inspect(rt.b.name);
    const appInfo = await rt.inspect(rt.app.name);
    const originInfo = await rt.inspect(rt.origin.name);
    check(
      'issuer-redis socket and state mount isolation',
      hasDest(issuerInfo, '/issuer-redis') &&
        !hasDest(issuerInfo, '/redis') &&
        hasDest(coordInfo, '/issuer-redis') &&
        hasDest(coordInfo, '/issuer-state') &&
        coordInfo.Mounts.find(m => m.Destination === '/issuer-state')?.RW === false &&
        !hasDest(aInfo, '/issuer-redis') &&
        !hasDest(bInfo, '/issuer-redis') &&
        !hasDest(appInfo, '/issuer-redis') &&
        !hasDest(originInfo, '/issuer-redis')
    );

    // Scenario 2: A acquires 5, accesses 5, origin + replay agree
    await submitAndWait({ action: 'acquire', client: 'A' });
    snap = await submitAndWait({ action: 'access', client: 'A', count: 5 });
    check('redis A acquired and delivered 5', snap.clients[0].delivered === 5 && snap.observation.origin_arrivals === 5 && snap.observation.spends === 5);

    // Scenario 3: Exhausted A refused, A refill refused, A alias refused, B succeeds independently
    snap = await submitAndWait({ action: 'access', client: 'A', count: 1 });
    check('redis exhausted A refused', snap.clients[0].refused === 1 && snap.observation.spends === 5);
    snap = await submitAndWait({ action: 'acquire', client: 'A' });
    check('redis A refill refused', snap.last === 'ALLOWANCE_REFUSED' && snap.observation.spends === 5);
    await submitAndWait({ action: 'alias', client: 'A' });
    snap = await submitAndWait({ action: 'acquire', client: 'A' });
    check('redis alias refill refused', snap.last === 'ALLOWANCE_REFUSED' && snap.observation.spends === 5);

    await submitAndWait({ action: 'acquire', client: 'B' });
    snap = await submitAndWait({ action: 'access', client: 'B', count: 1 });
    check('redis B independent delivery', snap.clients[1].delivered === 1 && snap.observation.origin_arrivals === 6 && snap.observation.spends === 6);

    // Scenario 4: Holder protection on client E
    snap = await submitAndWait({ action: 'holder-check' });
    check(
      'redis holder protection rejects wrong key without spend then delivers to owner',
      snap.holder_check?.state === 'PASS' &&
        snap.holder_check?.probe === 'REFUSED_WITHOUT_SPEND' &&
        snap.holder_check?.owner === 'DELIVERED' &&
        snap.observation.origin_arrivals === 7 &&
        snap.observation.spends === 7
    );

    // Verify controller snapshot leaks zero secrets/codes/tokens/vouchers
    const snapJson = JSON.stringify(snap);
    for (const secret of [...rt.seed.codes, rt.seed.alias]) {
      check('controller snapshot omits sensitive codes', !snapJson.includes(secret));
    }

    // Scenario 5: Actual issuer process stop/restart under continuous store (keep inside one 60s epoch so pending retry doesn't straddle epoch rollover)
    const epochLeft5 = 60000 - (Date.now() % 60000);
    if (epochLeft5 < 18000) {
      await sleep(epochLeft5 + 500);
    }
    await rt.stop(rt.issuer);
    await sleep(2200); // > 1.5s lease horizon: gateways A & B remain healthy & redeem!
    snap = await submitAndWait({ action: 'observe' });
    check('issuer stop sets issuer_available=false while A/B stay active', snap.members?.authority === 'ACTIVE' && snap.members?.issuer_available === false && snap.members?.processes?.a === true && snap.members?.processes?.b === true);

    // Acquire C while issuer is down -> must fail without granting quota
    snap = await submitAndWait({ action: 'acquire', client: 'C' });
    check('acquire refused while issuer process stopped', snap.clients[2].available === 0 || snap.clients[2].state !== 'usable');

    // E still has 4 valid issued tokens -> redeem one while issuer is stopped!
    snap = await submitAndWait({ action: 'access', client: 'E', count: 1 });
    check('existing issued tokens redeem while issuer stopped', snap.clients[4].delivered === 2 && snap.observation.spends === 8);

    // Cleanly remove old sockets and restart a fresh issuer process attaching to the continuous store
    await rt.removeSockets([...rt.sub('issuer-public', '/issuer-public'), ...rt.sub('admission', '/admission'), ...rt.sub('issuer-control', '/issuer-control')],
      'rm -- /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock');
    rt.issuer = await rt.start('issuer-retry', rust, rt.issuerMounts(),
      ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rt.storageArgs()], 'issuer-managed-started');
    await sleep(900);

    snap = await submitAndWait({ action: 'observe' });
    check('restarted issuer reattached to original coordinator cleanly', snap.members?.issuer_available === true && snap.members?.authority === 'ACTIVE');

    // Verify unchanged accounting (C resumes cleanly via retained or fresh acquisition)
    snap = await submitAndWait({ action: 'acquire', client: 'C' });
    check(
      `resumed acquisition on C succeeds after clean reattachment (got state=${snap.clients[2]?.state}, avail=${snap.clients[2]?.available}, last=${snap.last})`,
      snap.clients[2].available === 5
    );

    // Verify routing exercised both gateways A & B across all client reads
    let routeA = 0;
    let routeB = 0;
    for (const c of rt.clients) {
      const st = await c.call('path-stats');
      routeA += st.gateway_deliveries.a;
      routeB += st.gateway_deliveries.b;
    }
    check('both gateways active and handling traffic in redis mode', routeA > 0 && routeB > 0);

    // Clean stop & fence
    snap = await submitAndWait({ action: 'stop' });
    activeRuntimes = activeRuntimes.filter(x => x !== rt);
    check('redis primary stop fenced and cleaned up', snap.phase === 'STOPPED' && snap.cleanup.fence === true && snap.cleanup.removed === true);

    report.scenarios.redis_primary_15 = {
      compose_services: redisRoles.length,
      delivered_before_restart: 7,
      route_a: routeA,
      route_b: routeB,
      fence_complete: true,
      cleanup_removed: true,
    };
    report.scenarios.redis_issuer_restart_recovery = {
      outage_redeemed_e: true,
      reattached: true,
      resumed_c_available: 5,
    };
  }

  // ---------------------------------------------------------------------------
  // Scenario 6: Actual issuer Redis stop/restart/replacement latches issuance closed while A/B stay live
  // ---------------------------------------------------------------------------
  {
    const rt = new FiveClientRuntime({
      rolling: true,
      issuerStorage: 'redis',
      binariesDir: REDIS_BIN_DIR,
      onCheck: check,
    });
    activeRuntimes.push(rt);
    await rt.startNetwork();
    for (let i = 0; i < 2; i++) {
      await rt.clients[i].call('setup', { ca: rt.ca, policy: rt.seed.policy, code: rt.seed.codes[i] });
    }
    const a = rt.clients[0];
    const b = rt.clients[1];
    const acqA = await a.call('acquire');
    check('loss test: A acquired 5', acqA.accepted && acqA.count === 5);
    const readA1 = await a.call('read');
    check('loss test: A read 1 before redis loss', readA1.delivered);

    // Stop issuer-redis and replace with a brand new empty Redis on the SAME socket path!
    await rt.stop(rt.issuerRedis);
    await rt.removeSockets([...rt.sub('issuer-redis', '/issuer-redis')], 'rm -f /issuer-redis/redis.sock');
    rt.issuerRedis = await rt.start('issuer-redis-restarted', redis,
      [...rt.sub('issuer-redis', '/issuer-redis'), '--tmpfs', '/data:rw,size=1m,uid=10001,gid=10001'],
      ['redis-server', '--port', '0', '--unixsocket', '/issuer-redis/redis.sock', '--unixsocketperm', '600',
        '--save', '', '--appendonly', 'no', '--maxmemory', '33554432', '--maxmemory-policy', 'noeviction', '--databases', '1', '--protected-mode', 'yes', '--loglevel', 'notice'],
      'Ready to accept connections');

    await sleep(900);
    const statusAfterSwap = await rt.control({ action: 'status' });
    check('redis replacement permanently closes issuer_available without closing cluster authority', statusAfterSwap.state === 'ACTIVE' && statusAfterSwap.issuer_available === false);

    // B tries to acquire -> must fail (new issuer-redis is NEVER trusted)
    const acqB = await b.call('acquire');
    check('B acquire refused against replaced issuer-redis', !acqB.accepted);

    // Wait > 2s and confirm A's previously issued valid tokens STILL redeem through healthy A/B + replay Redis + origin!
    await sleep(2000);
    const readA2 = await a.call('read');
    const readA3 = await a.call('read');
    check('already-issued valid tokens continue through A/B after issuer-redis loss', readA2.delivered && readA3.delivered);
    const statusStillClosed = await rt.control({ action: 'status' });
    check('issuer_available remains permanently latched false', statusStillClosed.state === 'ACTIVE' && statusStillClosed.issuer_available === false);

    // Normal fence MUST honestly report fence_complete=false (cannot fabricate issuer retirement on lost store!)
    const fence = await rt.fence();
    check('fence refuses to fabricate issuer retirement on lost store', fence.fence_complete === false && fence.a_drained === true && fence.b_drained === true && fence.issuer_retired === false);

    // Stop remaining roles cleanly so all 5 kernel locks are released for offline faulted retirement check
    await rt.stop(rt.coordinator);
    await rt.stop(rt.issuer);
    await rt.stop(rt.a);
    await rt.stop(rt.b);
    await rt.stop(rt.origin);

    // Healthy offline_retire MUST fail closed against replaced/lost Redis
    let healthyRetireBlocked = false;
    try {
      await rt.offline('retire-separated-after-stop');
    } catch (e) {
      healthyRetireBlocked = e.code === 78;
    }
    check('healthy offline_retire refuses replaced redis', healthyRetireBlocked);

    // Explicit offline faulted retirement succeeds and honestly reports history-lost anchor seal
    const faultRetire = await rt.offline('retire-faulted-separated-after-stop');
    check(
      'faulted offline retire distinguishes history-lost anchor seal',
      faultRetire.stdout.includes('separated-faulted-history-lost') && !faultRetire.stdout.includes('redis-records-retired')
    );

    // Full cleanup
    const clean = await cleanupRuntime(rt);
    activeRuntimes = activeRuntimes.filter(x => x !== rt);
    check('loss test cleanup complete', clean.removed);
    report.scenarios.redis_store_loss_isolation = {
      issuer_available_after_swap: false,
      b_refused: true,
      a_continued_tokens_delivered: 3,
      fence_complete_honestly_false: true,
      offline_retire_faulted_output: faultRetire.stdout.trim(),
      cleanup_removed: clean.removed,
    };
  }

  // Scenario 7: Verify zero leaked owned containers, networks, or volumes remain
  const leftoverC = (await docker('ps', '-a', '--filter', 'name=tokenforge-t04-', '--format', '{{.Names}}')).stdout.trim();
  const leftoverV = (await docker('volume', 'ls', '--filter', 'name=tokenforge-t04-', '--format', '{{.Name}}')).stdout.trim();
  const leftoverN = (await docker('network', 'ls', '--filter', 'name=tokenforge-t04-', '--format', '{{.Name}}')).stdout.trim();
  check('zero leftover step3 test containers/volumes/networks', !leftoverC && !leftoverV && !leftoverN);
  report.cleanup.all_removed = true;
  report.state = 'PASS';
} catch (error) {
  report.failure = String(error?.message ?? 'integration-failure').slice(0, 180);
  report.state = 'FAIL';
  process.exitCode = 1;
} finally {
  for (const rt of [...activeRuntimes]) {
    await cleanupRuntime(rt);
  }
}

await mkdir(evidenceDir, { recursive: true });
const raw = JSON.stringify(report, null, 2) + '\n';
await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
await writeFile(evidenceDir + '/report.sha256.tmp', sha(Buffer.from(raw, 'utf8')) + '\n', { mode: 0o600 });
await rename(evidenceDir + '/report.sha256.tmp', evidenceDir + '/report.sha256');
console.log(JSON.stringify({
  suite: 'issuer-redis-step3-integration',
  state: report.state,
  assertions: report.assertions.length,
  report: evidenceDir + '/report.json',
  failure: report.failure,
}));
